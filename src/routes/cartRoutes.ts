import { Hono } from "hono";
import { protect } from "../middlewares";
import { cart } from "../controllers";
import { zValidator } from "@hono/zod-validator";
import { applyCouponSchema } from "../validation/coupon";
import {
  anonCartMatchSchema,
  anonCartSchema,
  cartSchema,
} from "../validation/cart";
import { anonProtect } from "../middlewares/authMiddleware";

const carts = new Hono();

carts.get("/", protect, (c) => cart.getCart(c));
carts.post("/", protect, zValidator("json", cartSchema), (c) =>
  cart.createCart(c)
);
carts.delete("/", protect, (c) => cart.deleteCart(c));
carts.delete("/cartItem/:id", protect, (c) => cart.deleteCartItem(c));
carts.get("/length", protect, (c) => cart.cartLength(c));
carts.post(
  "/coupon",
  protect,
  zValidator("json", applyCouponSchema),
  (c) => cart.applyCoupon(c)
);
carts.delete("/coupon", protect, (c) => cart.removeCoupon(c));

// Anon Carts
carts.get("/anon", anonProtect, (c) => cart.getAnonCart(c));
carts.post("/anon", zValidator("json", anonCartSchema), (c) =>
  cart.createAnonCart(c)
);
carts.get("/anon/length", anonProtect, (c) => cart.anonCartLength(c));
carts.delete("/anon/cartItem/:id", anonProtect, (c) =>
  cart.deleteAnonCartItem(c)
);

carts.post(
  "/anon/match",
  zValidator("json", anonCartMatchSchema),
  anonProtect,
  (c) => cart.matchAnonCart(c)
);

export default carts;
