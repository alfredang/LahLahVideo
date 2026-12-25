// Runs the pure quality check (quality.ts) on the open project, with what only the app knows:
// which files are missing and how large each caption is drawn.
import { useMemo } from "react";
import { CheckItem, checkProject, profileOf } from "./quality";
import { missingPaths, useMissing } from "./missing";
import { canvasSize } from "./project";
import { textBox } from "./raster";
import { project, useStore } from "./store";
import { Project } from "./types";

const check = (p: Project, missing: ReadonlySet<string>): CheckItem[] => checkProject(p, profileOf(p), { missing, textBox: (c) => textBox(c.text!, canvasSize(p).w) });

export const runCheck = () => check(project(), missingPaths());

export function useCheck(): CheckItem[] {
  const p = useStore((s) => s.project);
  const missing = useMissing();
  return useMemo(() => check(p, missing), [p, missing]);
}
