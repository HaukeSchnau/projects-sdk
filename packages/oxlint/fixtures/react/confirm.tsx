import { Button } from "@expo/ui/swift-ui";

export const Confirm = () => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- fixture: a role where a tag exists, outside Expo
  <div role="dialog">
    {/* oxlint-disable-next-line jsx-a11y/aria-role -- fixture: a role that isn't ARIA's, outside Expo */}
    <Button role="destructive" />
  </div>
);
