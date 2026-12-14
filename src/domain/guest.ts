import { z } from "zod";

export const guestDetails = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z
    .email()
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
  note: z.string().max(500),
});
