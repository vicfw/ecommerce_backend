import { relations } from "drizzle-orm";
import { integer, pgTable, real, varchar } from "drizzle-orm/pg-core";
import { cartsTable } from "./carts";
import { productsTable } from "./products";
import { anonCartsTable } from "./anonCarts";
import { productVariantsTable } from "./productVariants";

export const cartItemsTable = pgTable("cart_items", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  quantity: integer("quantity").notNull(),
  itemPrice: real("item_price").notNull(),
  productId: integer("product_id")
    .notNull()
    .references(() => productsTable.id, { onDelete: "cascade" }),
  cartId: integer("cart_id"),
  anonCartId: varchar("anon_cart_id", { length: 255 }),
  variantId: integer("variant_id").references(() => productVariantsTable.id, {
    onDelete: "set null",
  }),
});

export const cartItemsRelations = relations(cartItemsTable, ({ one }) => ({
  cart: one(cartsTable, {
    fields: [cartItemsTable.cartId],
    references: [cartsTable.id],
  }),
  anonCart: one(anonCartsTable, {
    fields: [cartItemsTable.anonCartId],
    references: [anonCartsTable.id],
  }),
  product: one(productsTable, {
    fields: [cartItemsTable.productId],
    references: [productsTable.id],
  }),
  variant: one(productVariantsTable, {
    fields: [cartItemsTable.variantId],
    references: [productVariantsTable.id],
  }),
}));
