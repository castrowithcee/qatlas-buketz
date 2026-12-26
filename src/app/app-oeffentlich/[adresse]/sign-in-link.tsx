import { buttonClass } from "@/app/_ui/button";
import { APP_SIGN_IN_PARAM } from "@/lib/auth/routes";

/** To the sign-in of the app at the address that is shown, from where it leads back there. */
export const SignInLink = () => (
  <a href={`?${APP_SIGN_IN_PARAM}`} className={buttonClass()}>
    Anmelden
  </a>
);
