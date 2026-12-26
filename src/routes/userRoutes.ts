import { Hono } from "hono";
import { user } from "../controllers";
import { isAdmin, protect } from "../middlewares";
import { zValidator } from "@hono/zod-validator";
import {
  changePhoneRequestSchema,
  changePhoneVerifySchema,
  updateUserAdminSchema,
} from "../validation/user";

const users = new Hono();

// Get All Users
users.get("/", protect, isAdmin, (c) => user.getUsers(c));

// Register User
users.post("/", (c) => user.createUser(c));

// Login User
users.post("/login", (c) => user.loginUser(c));

// Logout User
users.post("/logout", protect, (c) => user.logoutUser(c));

// Get User Profile
users.get("/me", protect, (c) => user.getMe(c));

// Update User Profile
users.patch("/", protect, (c) => user.updateUser(c));

// Change phone number (OTP to new number)
users.post(
  "/change-phone/request",
  protect,
  zValidator("json", changePhoneRequestSchema),
  (c) => user.requestChangePhone(c)
);

users.post(
  "/change-phone/verify",
  protect,
  zValidator("json", changePhoneVerifySchema),
  (c) => user.verifyChangePhone(c)
);

// Update User Role
users.patch("/role", protect, isAdmin, (c) => user.updateUserRole(c));

// Get user by id (admin)
users.get("/:id", protect, isAdmin, (c) => user.getUserById(c));

// Update user by id (admin)
users.patch(
  "/:id",
  protect,
  isAdmin,
  zValidator("json", updateUserAdminSchema),
  (c) => user.updateUserById(c)
);

export default users;
