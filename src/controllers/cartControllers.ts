import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { anonCartsTable } from "../db/schema/anonCarts";
import { cartItemsTable } from "../db/schema/cartItems";
import { cartsTable } from "../db/schema/carts";
import { couponsTable } from "../db/schema/coupons";
import { deliveryCostsTable } from "../db/schema/deliveryCosts";
import { productsTable } from "../db/schema/products";
import { productVariantsTable } from "../db/schema/productVariants";
import {
  calculatePriceAfterDiscount,
  calculateProfit,
} from "../utils/calculateProfit";
import {
  computeCouponAmount,
  couponRejectReason,
  normalizeCouponCode,
  syncCartCoupon,
} from "../utils/coupon";
import {
  availableStock,
  expireStaleReservations,
  quantityLimitError,
  type DbOrTrx,
  type ProductStock,
} from "../utils/inventory";

const resolveCartVariant = async (
  productId: number,
  requestedVariantId?: number | null,
) => {
  if (requestedVariantId) {
    const [variant] = await db
      .select()
      .from(productVariantsTable)
      .where(
        and(
          eq(productVariantsTable.id, requestedVariantId),
          eq(productVariantsTable.productId, productId),
          eq(productVariantsTable.isActive, true),
        ),
      )
      .limit(1);

    if (!variant) {
      throw new HTTPException(400, {
        message: "Invalid variant selection",
        cause: "invalid variant",
      });
    }
    return variant;
  }

  const [defaultVariant] = await db
    .select()
    .from(productVariantsTable)
    .where(
      and(
        eq(productVariantsTable.productId, productId),
        eq(productVariantsTable.isActive, true),
      ),
    )
    .orderBy(desc(productVariantsTable.isDefault), asc(productVariantsTable.id))
    .limit(1);

  return defaultVariant ?? null;
};

const cartProductQuantity = async (
  trx: DbOrTrx,
  cartId: number,
  productId: number,
) => {
  const [row] = await trx
    .select({
      total: sql<number>`COALESCE(SUM(${cartItemsTable.quantity}), 0)`,
    })
    .from(cartItemsTable)
    .where(
      and(
        eq(cartItemsTable.cartId, cartId),
        eq(cartItemsTable.productId, productId),
      ),
    );

  return Number(row?.total ?? 0);
};

const assertCartIncreaseFitsStock = async (
  trx: DbOrTrx,
  cartId: number | null,
  productId: number,
) => {
  const [product] = await trx
    .select()
    .from(productsTable)
    .where(eq(productsTable.id, productId));

  if (!product) {
    throw new HTTPException(400, {
      message: "Product not found",
      cause: "product not found",
    });
  }

  const currentQty = cartId
    ? await cartProductQuantity(trx, cartId, product.id)
    : 0;

  if (currentQty + 1 > availableStock(product)) {
    throw quantityLimitError();
  }
};

const withAvailableQuantity = <
  T extends {
    product: (ProductStock & Record<string, unknown>) | null;
  },
>(
  items: T[],
) =>
  items.map((item) => ({
    ...item,
    product: item.product
      ? {
          ...item.product,
          availableQuantity: availableStock(item.product),
        }
      : item.product,
  }));

export const getCart = async (c: Context) => {
  const user = c.get("user");

  const cart = await cartGetter(db, user.id);

  return c.json({
    success: true,
    data: cart,
    message: "Cart retrieved successfully ",
  });
};

export const cartLength = async (c: Context) => {
  const user = c.get("user");

  const [result] = await db
    .select({
      totalItems: sql<number>`COALESCE(SUM(${cartItemsTable.quantity}), 0)`.as(
        "totalItems",
      ),
    })
    .from(cartsTable)
    .leftJoin(cartItemsTable, eq(cartItemsTable.cartId, cartsTable.id))
    .where(eq(cartsTable.userId, user.id))
    .groupBy(cartsTable.id)
    .limit(1);

  return c.json({
    success: true,
    data: result ? +result.totalItems : 0,
    message: "Cart length retrieved successfully",
  });
};

export const createCart = async (c: Context) => {
  const { productId, increment, deliveryCostId, variantId } =
    await c.req.json();
  const user = c.get("user");

  await expireStaleReservations();

  const [product] = await db
    .select()
    .from(productsTable)
    .where(eq(productsTable.id, productId));

  if (!product) {
    throw new HTTPException(400, {
      message: "Product not found",
      cause: "product not found",
    });
  }

  if (!product.isActive) {
    throw new HTTPException(400, {
      message: "Product is currently unavailable",
      cause: "product inactive",
    });
  }

  const resolvedVariant = await resolveCartVariant(productId, variantId);
  const resolvedVariantId = resolvedVariant?.id ?? null;

  const cart = await db.transaction(async (trx) => {
    const [cart] = await trx
      .select()
      .from(cartsTable)
      .where(eq(cartsTable.userId, user.id))
      .limit(1);

    if (!cart) {
      await assertCartIncreaseFitsStock(trx, null, product.id);

      const [createdCart] = await trx
        .insert(cartsTable)
        .values({
          userId: user.id,
          price: product.price,
          deliveryCostId,
          discountPrice: calculatePriceAfterDiscount(
            product.price,
            product.discount || 0,
          ),
          profitFromDiscount: product.discount
            ? calculateProfit(product.price, product.discount)
            : 0,
          totalDiscountPercentage: product.discount || 0,
        })
        .returning();

      await trx.insert(cartItemsTable).values({
        cartId: createdCart.id,
        productId: product.id,
        quantity: 1,
        itemPrice: product.price,
        variantId: resolvedVariantId,
      });

      return await cartGetter(trx, user.id);
    } else {
      const [existingCartItem] = await trx
        .select()
        .from(cartItemsTable)
        .where(
          and(
            eq(cartItemsTable.cartId, cart.id),
            eq(cartItemsTable.productId, product.id),
            resolvedVariantId
              ? eq(cartItemsTable.variantId, resolvedVariantId)
              : isNull(cartItemsTable.variantId),
          ),
        )
        .limit(1);

      if (!existingCartItem || increment) {
        await assertCartIncreaseFitsStock(trx, cart.id, product.id);
      }

      if (existingCartItem) {
        await trx
          .update(cartItemsTable)
          .set({
            quantity: increment
              ? sql`${cartItemsTable.quantity} + 1`
              : sql`${cartItemsTable.quantity} - 1`,
            itemPrice: increment
              ? sql`${cartItemsTable.itemPrice} + ${product.price}`
              : sql`${cartItemsTable.itemPrice} - ${product.price}`,
          })
          .where(eq(cartItemsTable.id, existingCartItem.id));
      } else {
        await trx.insert(cartItemsTable).values({
          cartId: cart.id,
          productId: product.id,
          quantity: 1,
          itemPrice: product.price,
          variantId: resolvedVariantId,
        });
      }

      const itemDiscountPrice = calculatePriceAfterDiscount(
        product.price,
        product.discount || 0,
      );
      const itemProfit = calculateProfit(product.price, product.discount || 0);

      const discountPrice = increment
        ? (cart.discountPrice || 0) + itemDiscountPrice
        : (cart.discountPrice || 0) - itemDiscountPrice;

      const profitFromDiscount = increment
        ? (cart.profitFromDiscount || 0) + itemProfit
        : (cart.profitFromDiscount || 0) - itemProfit;

      await trx
        .update(cartsTable)
        .set({
          price: increment
            ? cart.price + product.price
            : cart.price - product.price,
          discountPrice,
          profitFromDiscount,
          totalDiscountPercentage: product.discount || 0,
        })
        .where(eq(cartsTable.id, cart.id))
        .returning();

      await syncCartCoupon(trx, cart.id);
      return await cartGetter(trx, user.id);
    }
  });

  return c.json({
    success: true,
    data: cart,
    message: `Cart ${cart ? "updated" : "created"} successfully`,
  });
};

export const deleteCart = async (c: Context) => {
  const user = c.get("user");

  await db.delete(cartsTable).where(eq(cartsTable.userId, user.id));

  return c.json({
    success: true,
    message: "Cart deleted successfully",
  });
};

// Anon Cart Routes
export const getAnonCart = async (c: Context) => {
  const { anoncartid } = await c.req.header();

  const cart = await anonCartGetter(db, +anoncartid);

  return c.json({
    success: true,
    data: cart,
    message: "Cart retrieved successfully ",
  });
};

export const createAnonCart = async (c: Context) => {
  const { productId, increment, deliveryCostId, variantId } =
    await c.req.json();
  const { anoncartid } = await c.req.header();

  await expireStaleReservations();

  const [product] = await db
    .select()
    .from(productsTable)
    .where(eq(productsTable.id, productId));

  if (!product) {
    throw new HTTPException(400, {
      message: "Product not found",
      cause: "product not found",
    });
  }

  if (!product.isActive) {
    throw new HTTPException(400, {
      message: "Product is currently unavailable",
      cause: "product inactive",
    });
  }

  const resolvedVariant = await resolveCartVariant(productId, variantId);
  const resolvedVariantId = resolvedVariant?.id ?? null;

  const cart = await db.transaction(async (trx) => {
    // No anonCartId header on first add — skip lookup (+undefined === NaN breaks PG).
    const [cart] = anoncartid
      ? await trx
          .select()
          .from(anonCartsTable)
          .where(eq(anonCartsTable.id, +anoncartid))
          .limit(1)
      : [undefined];

    if (!cart) {
      await assertCartIncreaseFitsStock(trx, null, product.id);

      const [createdCart] = await trx
        .insert(anonCartsTable)
        .values({
          price: product.price,
          deliveryCostId,
          discountPrice: calculatePriceAfterDiscount(
            product.price,
            product.discount || 0,
          ),
          profitFromDiscount: product.discount
            ? calculateProfit(product.price, product.discount)
            : 0,
          totalDiscountPercentage: product.discount || 0,
        })
        .returning();

      await trx.insert(cartItemsTable).values({
        cartId: createdCart.id,
        productId: product.id,
        quantity: 1,
        itemPrice: product.price,
        variantId: resolvedVariantId,
      });

      return await anonCartGetter(trx, createdCart.id);
    } else {
      const [existingCartItem] = await trx
        .select()
        .from(cartItemsTable)
        .where(
          and(
            eq(cartItemsTable.cartId, cart.id),
            eq(cartItemsTable.productId, product.id),
            resolvedVariantId
              ? eq(cartItemsTable.variantId, resolvedVariantId)
              : isNull(cartItemsTable.variantId),
          ),
        )
        .limit(1);

      if (!existingCartItem || increment) {
        await assertCartIncreaseFitsStock(trx, cart.id, product.id);
      }

      if (existingCartItem) {
        await trx
          .update(cartItemsTable)
          .set({
            quantity: increment
              ? sql`${cartItemsTable.quantity} + 1`
              : sql`${cartItemsTable.quantity} - 1`,
            itemPrice: increment
              ? sql`${cartItemsTable.itemPrice} + ${product.price}`
              : sql`${cartItemsTable.itemPrice} - ${product.price}`,
          })
          .where(eq(cartItemsTable.id, existingCartItem.id));
      } else {
        await trx.insert(cartItemsTable).values({
          cartId: cart.id,
          productId: product.id,
          quantity: 1,
          itemPrice: product.price,
          variantId: resolvedVariantId,
        });
      }

      const itemDiscountPrice = calculatePriceAfterDiscount(
        product.price,
        product.discount || 0,
      );
      const itemProfit = calculateProfit(product.price, product.discount || 0);

      const discountPrice = increment
        ? (cart.discountPrice || 0) + itemDiscountPrice
        : (cart.discountPrice || 0) - itemDiscountPrice;

      const profitFromDiscount = increment
        ? (cart.profitFromDiscount || 0) + itemProfit
        : (cart.profitFromDiscount || 0) - itemProfit;

      await trx
        .update(anonCartsTable)
        .set({
          price: increment
            ? cart.price + product.price
            : cart.price - product.price,
          discountPrice,
          profitFromDiscount,
          totalDiscountPercentage: product.discount || 0,
        })
        .where(eq(anonCartsTable.id, cart.id))
        .returning();

      return await anonCartGetter(trx, cart.id);
    }
  });

  return c.json({
    success: true,
    data: cart,
    message: `Cart ${cart ? "updated" : "created"} successfully`,
  });
};

export const anonCartLength = async (c: Context) => {
  const { anoncartid } = await c.req.header();

  const [result] = await db
    .select({
      totalItems: sql<number>`COALESCE(SUM(${cartItemsTable.quantity}), 0)`.as(
        "totalItems",
      ),
    })
    .from(anonCartsTable)
    .leftJoin(cartItemsTable, eq(cartItemsTable.cartId, anonCartsTable.id))
    .where(eq(anonCartsTable.id, +anoncartid))
    .groupBy(anonCartsTable.id)
    .limit(1);

  return c.json({
    success: true,
    data: result ? +result.totalItems : 0,
    message: "Cart length retrieved successfully",
  });
};

export const deleteCartItem = async (c: Context) => {
  const { id } = c.req.param();
  const user = c.get("user");

  return await db.transaction(async (trx) => {
    const cart = await cartGetter(trx, user.id);

    if (!cart) {
      throw new HTTPException(400, {
        message:
          "The system was unable to locate a cart for the specified user id",
      });
    }

    const [cartItem] = await trx
      .select()
      .from(cartItemsTable)
      .where(eq(cartItemsTable.id, +id))
      .leftJoin(productsTable, eq(productsTable.id, cartItemsTable.productId));

    if (!cartItem) {
      throw new HTTPException(400, {
        message:
          "The system was unable to locate a cartItem for the specified id",
      });
    }

    if (cart.cartItems.length === 1) {
      await trx.delete(cartsTable).where(eq(cartsTable.userId, user.id));

      return c.json({
        success: true,
        message: "cartItem deleted successfully",
      });
    } else {
      if (!cartItem.products) {
        throw new HTTPException(400, {
          message:
            "The system was unable to locate a product for the specified cartItem id",
        });
      }

      const { products } = cartItem;
      const qty = cartItem.cart_items.quantity;
      const unitAfterDiscount = calculatePriceAfterDiscount(
        products.price,
        products.discount || 0,
      );
      const unitProfit = calculateProfit(
        products.price,
        products.discount || 0,
      );

      await trx
        .update(cartsTable)
        .set({
          price: cart.price - cartItem.cart_items.itemPrice,
          profitFromDiscount: (cart.profitFromDiscount || 0) - unitProfit * qty,
          totalDiscountPercentage: cart.totalDiscountPercentage || 0,
          discountPrice: (cart.discountPrice || 0) - unitAfterDiscount * qty,
        })
        .where(eq(cartsTable.userId, user.id));

      await syncCartCoupon(trx, cart.id);
    }

    await trx.delete(cartItemsTable).where(eq(cartItemsTable.id, +id));

    return c.json({
      success: true,
      message: "cartItem deleted successfully",
    });
  });
};

export const applyCoupon = async (c: Context) => {
  const user = c.get("user");
  const { code: rawCode } = await c.req.json();
  const code = normalizeCouponCode(String(rawCode ?? ""));

  const cart = await db.transaction(async (trx) => {
    const [existing] = await trx
      .select()
      .from(cartsTable)
      .where(eq(cartsTable.userId, user.id));

    if (!existing) {
      throw new HTTPException(400, { message: "Cart is empty" });
    }

    const [coupon] = await trx
      .select()
      .from(couponsTable)
      .where(eq(couponsTable.code, code));

    const reason = couponRejectReason(coupon, existing.discountPrice || 0);
    if (reason || !coupon) {
      throw new HTTPException(400, {
        message: reason || "کد تخفیف معتبر نیست",
      });
    }

    const couponAmount = computeCouponAmount(
      coupon,
      existing.discountPrice || 0,
    );

    await trx
      .update(cartsTable)
      .set({
        couponCode: coupon.code,
        couponAmount,
        updatedAt: new Date(),
      })
      .where(eq(cartsTable.id, existing.id));

    return await cartGetter(trx, user.id);
  });

  return c.json({
    success: true,
    data: cart,
    message: "Coupon applied successfully",
  });
};

export const removeCoupon = async (c: Context) => {
  const user = c.get("user");

  const cart = await db.transaction(async (trx) => {
    const [existing] = await trx
      .select()
      .from(cartsTable)
      .where(eq(cartsTable.userId, user.id));

    if (!existing) {
      throw new HTTPException(400, { message: "Cart is empty" });
    }

    await trx
      .update(cartsTable)
      .set({
        couponCode: null,
        couponAmount: 0,
        updatedAt: new Date(),
      })
      .where(eq(cartsTable.id, existing.id));

    return await cartGetter(trx, user.id);
  });

  return c.json({
    success: true,
    data: cart,
    message: "Coupon removed successfully",
  });
};

export const deleteAnonCartItem = async (c: Context) => {
  const { id } = c.req.param();
  const { anoncartid } = await c.req.header();

  return db.transaction(async (trx) => {
    const anonCart = await anonCartGetter(trx, +anoncartid);
    if (!anonCart) {
      throw new HTTPException(400, {
        message:
          "The system was unable to locate a cart for the specified UUID",
      });
    }

    const [cartItem] = await trx
      .select()
      .from(cartItemsTable)
      .where(eq(cartItemsTable.id, +id))
      .leftJoin(productsTable, eq(productsTable.id, cartItemsTable.productId));

    if (!cartItem) {
      throw new HTTPException(400, {
        message:
          "The system was unable to locate a cartItem for the specified id",
      });
    }

    if (anonCart.cartItems.length === 1) {
      await trx
        .delete(anonCartsTable)
        .where(eq(anonCartsTable.id, +anoncartid));
    } else {
      if (!cartItem.products) {
        throw new HTTPException(400, {
          message:
            "The system was unable to locate a product for the specified cartItem id",
        });
      }

      const { products } = cartItem;
      const discountPrice = products.price * (products.discount || 0 / 100);
      const price = anonCart.price - cartItem.cart_items.itemPrice;

      await trx
        .update(cartsTable)
        .set({
          price,
          profitFromDiscount: anonCart.profitFromDiscount || 0 - discountPrice,
          totalDiscountPercentage:
            anonCart.totalDiscountPercentage || -(products.discount || 0),
          discountPrice:
            (anonCart.discountPrice || 0) - (products.price - discountPrice),
        })
        .where(eq(cartsTable.userId, +anoncartid));
    }

    await db.delete(cartItemsTable).where(eq(cartItemsTable.id, +id));

    return c.json({
      success: true,
      message:
        anonCart.cartItems.length === 1
          ? "cart deleted successfully"
          : "cartItem deleted successfully",
    });
  });
};

export const matchAnonCart = async (c: Context) => {
  const { anoncartid } = await c.req.header();
  const { userId } = await c.req.json();

  const result = await db.transaction(async (trx) => {
    const anonCart = await anonCartGetter(trx, +anoncartid);

    if (!anonCart) {
      throw new HTTPException(400, {
        message:
          "The system was unable to locate a cart for the specified anoncartid",
      });
    }

    const isCartExist = await trx.query.cartsTable.findFirst({
      where: eq(cartsTable.userId, userId),
    });

    if (isCartExist) {
      await trx.delete(cartsTable).where(eq(cartsTable.userId, userId));
    }

    const [cart] = await trx
      .insert(cartsTable)
      .values({
        userId,
        price: anonCart.price,
        profitFromDiscount: anonCart.profitFromDiscount,
        totalDiscountPercentage: anonCart.totalDiscountPercentage,
        discountPrice: anonCart.discountPrice,
        deliveryCostId: anonCart.deliveryCostId,
      })
      .returning();

    for (const item of anonCart.cartItems) {
      await trx.insert(cartItemsTable).values({
        cartId: cart.id,
        productId: item.productId,
        variantId: item.variantId ?? null,
        quantity: item.quantity,
        itemPrice: item.itemPrice,
      });
    }

    await trx.delete(anonCartsTable).where(eq(anonCartsTable.id, +anoncartid));

    if (Array.isArray(anonCart.cartItems)) {
      for (const item of anonCart.cartItems) {
        await trx.delete(cartItemsTable).where(eq(cartItemsTable.id, item.id));
      }
    }

    return await cartGetter(trx, userId);
  });

  return c.json({
    success: true,
    data: result,
    message: "Cart replaced successfully",
  });
};

export const cartGetter = async <
  T extends Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
>(
  trx: T,
  userId: number,
) => {
  const [cart] = await trx
    .select()
    .from(cartsTable)
    .where(eq(cartsTable.userId, userId));

  if (!cart) return null;

  let deliveryCost = null;
  if (cart.deliveryCostId) {
    const [cost] = await trx
      .select()
      .from(deliveryCostsTable)
      .where(eq(deliveryCostsTable.id, cart.deliveryCostId))
      .orderBy(desc(deliveryCostsTable.createdAt))
      .limit(1);

    if (cost) {
      deliveryCost = {
        id: cost.id,
        cost: cost.cost,
      };
    }
  }

  const cartItems = await trx
    .select({
      id: cartItemsTable.id,
      productId: cartItemsTable.productId,
      variantId: cartItemsTable.variantId,
      quantity: cartItemsTable.quantity,
      itemPrice: cartItemsTable.itemPrice,
      variant: {
        id: productVariantsTable.id,
        title: productVariantsTable.title,
        options: productVariantsTable.options,
        price: productVariantsTable.price,
        sellingPrice: productVariantsTable.sellingPrice,
        stock: productVariantsTable.stock,
        isUnlimitedStock: productVariantsTable.isUnlimitedStock,
        images: productVariantsTable.images,
        isActive: productVariantsTable.isActive,
      },
      product: {
        id: productsTable.id,
        quantity: productsTable.quantity,
        reservedQuantity: productsTable.reservedQuantity,
        prName: productsTable.prName,
        enName: productsTable.enName,
        slug: productsTable.slug,
        price: productsTable.price,
        discount: productsTable.discount,
        weight: productsTable.weight,
        description: productsTable.description,
        images: productsTable.images,
        point: productsTable.point,
        isActive: productsTable.isActive,
        createdAt: productsTable.createdAt,
        updatedAt: productsTable.updatedAt,
      },
    })
    .from(cartItemsTable)
    .where(
      and(eq(cartItemsTable.cartId, cart.id), gt(cartItemsTable.quantity, 0)),
    )
    .leftJoin(productsTable, eq(productsTable.id, cartItemsTable.productId))
    .leftJoin(
      productVariantsTable,
      and(
        eq(productVariantsTable.id, cartItemsTable.variantId),
        eq(productVariantsTable.productId, productsTable.id),
      ),
    )
    .orderBy(desc(cartItemsTable.id));

  return {
    ...cart,
    deliveryCost: deliveryCost || {},
    cartItems: withAvailableQuantity(cartItems || []),
  };
};

const anonCartGetter = async <
  T extends Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
>(
  trx: T,
  cartId: number,
) => {
  const [cart] = await trx
    .select()
    .from(anonCartsTable)
    .where(eq(anonCartsTable.id, cartId));

  if (!cart) return null;

  let deliveryCost = null;
  if (cart.deliveryCostId) {
    const [cost] = await trx
      .select()
      .from(deliveryCostsTable)
      .where(eq(deliveryCostsTable.id, cart.deliveryCostId))
      .orderBy(desc(deliveryCostsTable.createdAt))
      .limit(1);

    if (cost) {
      deliveryCost = {
        id: cost.id,
        cost: cost.cost,
      };
    }
  }

  const cartItems = await trx
    .select({
      id: cartItemsTable.id,
      productId: cartItemsTable.productId,
      variantId: cartItemsTable.variantId,
      quantity: cartItemsTable.quantity,
      itemPrice: cartItemsTable.itemPrice,
      variant: {
        id: productVariantsTable.id,
        title: productVariantsTable.title,
        options: productVariantsTable.options,
        price: productVariantsTable.price,
        sellingPrice: productVariantsTable.sellingPrice,
        stock: productVariantsTable.stock,
        isUnlimitedStock: productVariantsTable.isUnlimitedStock,
        images: productVariantsTable.images,
        isActive: productVariantsTable.isActive,
      },
      product: {
        id: productsTable.id,
        quantity: productsTable.quantity,
        reservedQuantity: productsTable.reservedQuantity,
        prName: productsTable.prName,
        enName: productsTable.enName,
        slug: productsTable.slug,
        price: productsTable.price,
        discount: productsTable.discount,
        weight: productsTable.weight,
        description: productsTable.description,
        images: productsTable.images,
        point: productsTable.point,
        isActive: productsTable.isActive,
        createdAt: productsTable.createdAt,
        updatedAt: productsTable.updatedAt,
      },
    })
    .from(cartItemsTable)
    .where(
      and(eq(cartItemsTable.cartId, cart.id), gt(cartItemsTable.quantity, 0)),
    )
    .leftJoin(productsTable, eq(productsTable.id, cartItemsTable.productId))
    .leftJoin(
      productVariantsTable,
      and(
        eq(productVariantsTable.id, cartItemsTable.variantId),
        eq(productVariantsTable.productId, productsTable.id),
      ),
    )
    .orderBy(desc(cartItemsTable.id));

  return {
    ...cart,
    deliveryCost: deliveryCost || {},
    cartItems: withAvailableQuantity(cartItems || []),
  };
};
