import { useState } from "react";
import { importDialog, newProjectAction, openPath, placeDropped } from "../actions";
import { buildDemoProject } from "../lib/demo";
import { recents } from "../lib/projectio";
import { isDesktop } from "../lib/platform";
import { setUI } from "../lib/store";
import { toast } from "../lib/toast";
import { Btn, Icon } from "./ui";

/** The empty player: one big place to drop a video, and two other ways to begin. */
export function EmptyStage() {
  const [busy, setBusy] = useState(false);
  const recent = isDesktop ? recents().slice(0, 3) : [];
  return (
    <div className="empty-stage">
      <div className="empty-player">
        <button type="button" className="empty-drop" onClick={() => void importDialog().then((items) => placeDropped(items ?? [], -1, -1))}>
          <Icon name="import" size={30} />
          <b>Drop a video to start editing</b>
          <span>or click to choose an MP4, photo or song</span>
        </button>
        <div className="row wrap">
          <Btn icon="spark" label="Create with AI" onClick={() => setUI({ aiOpen: true })} tip="Describe the video you want" />
          <Btn
            icon="play"
            label={busy ? "Building the demo…" : "Try the demo"}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                newProjectAction(await buildDemoProject());
                toast("Demo loaded. Press Space to play.", "ok");
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
        {recent.map((r) => (
          <button type="button" key={r.path} className="linkish" title={r.path} onClick={() => openPath(r.path)}>
            Recent: {r.name}
          </button>
        ))}
      </div>
    </div>
  );
}
