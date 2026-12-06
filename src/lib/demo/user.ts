import { demoAvatarUrl } from "./avatars";

/**
 * The demo's signed-in persona. Its own module so the nav bar, which mounts on
 * every page, can name it without pulling the demo seed and store into every
 * route's bundle.
 */
export const DEMO_USER = {
  id: "demo-user",
  name: "Dana Whitfield",
  email: "secretary@riverbend.example",
  role: "SUPERUSER" as const,
  image: demoAvatarUrl("demo-user"),
};
