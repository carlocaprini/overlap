import { type FocusPolicy } from "./config";
export {
  defaultFocusPolicy,
  focusPolicySchema,
  focusFileSchema,
  upgradeFocusConfig,
} from "./config";

// Membership alone is not write authorization; adapters must establish it.
export function isSelectedFocusDestination(
  policy: FocusPolicy,
  selected: { google: string[]; icloud: string[] },
) {
  const destination = policy.destination;
  return (
    !destination || selected[destination.provider].includes(destination.id)
  );
}
