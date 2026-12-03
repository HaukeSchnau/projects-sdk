import { Button } from "@expo/ui/swift-ui";
import { View } from "react-native";

// @expo/ui's `role` is the button's kind, and React Native has no `<dialog>`.
export const Confirm = () => (
  <View role="dialog">
    <Button role="destructive" />
  </View>
);
