import { FrameMessages } from "@/i18n/frame-messages";

/** Signing out there may ask a question of the frame. */
export default function ConnectLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <FrameMessages more={["connections"]}>{children}</FrameMessages>;
}
