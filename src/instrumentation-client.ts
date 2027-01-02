import { watchFocusLook } from "@/app/_ui/focus-look";
import { keepInput } from "@/app/_ui/keep-input";

keepInput(window);
watchFocusLook(window);

export { navigationStarts as onRouterTransitionStart } from "@/app/_ui/page-loading/navigation";
