import { meetingUrl } from "./meeting";
import { z } from "zod";

export const guestDetails = z.strictObject({
  meetingUrl: z.union([z.string().regex(/^ *$/), meetingUrl]).optional(),
  name: z.string().trim().min(1).max(100),
  email: z
    .email()
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
  note: z.string().max(500),
});
