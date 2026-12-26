import { z } from "zod";
import { ORDER_STATUSES } from "../constants/orderStatus";

export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
});