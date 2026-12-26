import { z } from "zod";

export const addressSchema = z.object({
  address: z.string().min(6).max(100),
  street: z.string(),
  city: z.string(),
  zipCode: z.string().min(10).max(10),
  province: z.string(),
  plate: z.string(),
  floor: z.string().optional(),
  receiverName: z.string(),
  receiverLastName: z.string(),
  receiverPhoneNumber: z.string(),
  isDefault: z.boolean(),
});

export const addressSchemaPartial = addressSchema.partial();

export const deleteAddressSchema = z.object({
  id: z
    .string()
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().positive()),
});

export const deleteAddressBulkSchema = z.object({
  addressIds: z
    .array(z.number().positive())
    .min(1, "At least one address ID is required"),
});