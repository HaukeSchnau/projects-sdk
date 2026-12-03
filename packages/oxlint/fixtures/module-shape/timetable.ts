// Metro picks Lesson.web.ts on the web from the import without an extension.
import { Lesson } from "./Lesson";
// A component's file isn't a module, so its other exports are imported by name.
import type { CardProps } from "./Card";
// Assets aren't our modules: shaders export their own names, imported as a namespace.
import * as shader from "./shader.wgsl";
// oxlint-disable-next-line schnau/module-shape -- fixture: a member import without the extension
import { reason } from "./Absence";
// oxlint-disable-next-line schnau/module-shape -- fixture: a member import through a subpath import without the extension
import { scale } from "#/Grade";

export const card: CardProps = { title: Lesson.start };

export const timetable = [shader, reason, scale];
