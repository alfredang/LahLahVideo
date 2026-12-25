import { apply, pause, seek, setUI, useStore } from "../lib/store";
import { useCheck } from "../lib/check";
import { CheckItem, countChecks, ProfileId, profileOf, PROFILES, setProfile, summary, WATCH_ONCE } from "../lib/quality";
import { Btn, Icon, Section } from "./ui";

const ICON = { fix: "alert", look: "eye", ok: "check" };
const WORD = { fix: "To fix", look: "To look at", ok: "Passed" };

/** How the check went, in one line. Shown at the top of the Check tab and in the Export dialog. */
export function CheckSummary({ items }: { items: CheckItem[] }) {
  const level = countChecks(items).fix ? "fix" : "ok";
  return (
    <span className={`check-sum ${items.length ? level : ""}`} role="status">
      <Icon name={!items.length ? "checklist" : ICON[level]} size={17} />
      {summary(items)}
    </span>
  );
}

function show(item: CheckItem) {
  pause();
  // Just inside the clip, so the player shows it and not the shot before.
  if (item.t !== undefined) seek(item.t + 0.05);
  setUI({ selectedId: item.clipId ?? null });
}

function Row({ item }: { item: CheckItem }) {
  const text = (
    <>
      <span title={WORD[item.level]}>
        <Icon name={ICON[item.level]} size={16} />
      </span>
      <span>
        <b>{item.title}</b>
        {item.detail && <small>{item.detail}</small>}
      </span>
    </>
  );
  return (
    <li className={`check-item is-${item.level}`}>
      {item.t === undefined ? (
        <div className="check-text">{text}</div>
      ) : (
        <button type="button" className="check-text" title="Show it in the player and on the timeline" onClick={() => show(item)}>
          {text}
        </button>
      )}
      {item.fix && <Btn label={item.fix.label} tip={`${item.fix.label}. Undo takes it back.`} onClick={() => apply(item.fix!.run)} />}
    </li>
  );
}

/** Quality check: what the app can measure, then a short list only a person can judge. */
export function Check() {
  const p = useStore((s) => s.project);
  const watched = useStore((s) => s.ui.watched);
  const items = useCheck();
  const todo = items.filter((x) => x.level !== "ok");
  const passed = items.filter((x) => x.level === "ok");
  return (
    <div className="insp-body check-body">
      <label className="field-label" htmlFor="check-for">
        What is this video for?
      </label>
      <select id="check-for" value={profileOf(p)} onChange={(e) => apply((q) => setProfile(q, e.target.value as ProfileId))}>
        {PROFILES.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      <CheckSummary items={items} />
      {!items.length ? (
        <p className="hint">Add clips to the timeline and LahLah checks them as you edit.</p>
      ) : (
        <>
          <ul className="check-list">
            {todo.map((x) => (
              <Row key={x.id} item={x} />
            ))}
          </ul>
          <Section title="Watch it once yourself">
            <p className="hint">LahLah cannot judge these. Play it from the start, then tick what you saw.</p>
            {WATCH_ONCE.map((w) => (
              <label key={w.id} className="check">
                <input type="checkbox" checked={watched.includes(w.id)} onChange={(e) => setUI({ watched: e.target.checked ? [...watched, w.id] : watched.filter((x) => x !== w.id) })} />
                {w.label}
              </label>
            ))}
          </Section>
          {passed.length > 0 && (
            <Section title={`Passed (${passed.length})`} closed>
              <ul className="check-list">
                {passed.map((x) => (
                  <Row key={x.id} item={x} />
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
