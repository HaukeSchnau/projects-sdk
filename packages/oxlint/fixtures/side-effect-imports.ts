// Stylesheets and fonts load for their side effect, and so does what the Expo part allows.
import "./theme.css";
import "@fontsource/inter";
import "@fontsource-variable/inter/wght.css";
import "react-native-gesture-handler";
import "expo-router/entry";
// oxlint-disable-next-line import/no-unassigned-import -- fixture: a module imported for its side effect
import "./polyfills.ts";

export const loaded = true;
