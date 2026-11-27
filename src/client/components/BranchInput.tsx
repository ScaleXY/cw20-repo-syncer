import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { IconX } from "./icons";
import { cx } from "./ui";

type Mode = "default" | "list" | "all";

function modeOf(branches: string[]): Mode {
  if (branches.includes("*")) return "all";
  return branches.length ? "list" : "default";
}

const VALID = /^[^\s~^:?*[\\]+$/;

/**
 * Branch selection for fork sync. Encodes to the API's `branches` array:
 * [] = source default branch only, ["*"] = every branch, otherwise explicit names.
 */
export function BranchInput({
  value,
  onChange,
  defaultBranch,
  onIncompleteChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  defaultBranch: string | null;
  /** True while "Specific branches" is chosen but none are listed ([] would mean "default branch"). */
  onIncompleteChange?: (incomplete: boolean) => void;
}) {
  const [mode, setMode] = useState<Mode>(() => modeOf(value));
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<string[]>(() => value.filter((b) => b !== "*"));
  const name = useId();
  const inputId = useId();
  const reportRef = useRef(onIncompleteChange);
  reportRef.current = onIncompleteChange;
  const incomplete = mode === "list" && kept.length === 0;
  useEffect(() => reportRef.current?.(incomplete), [incomplete]);

  const pick = (next: Mode) => {
    setMode(next);
    setError(null);
    if (next === "default") onChange([]);
    else if (next === "all") onChange(["*"]);
    else onChange(kept);
  };

  const add = (raw: string) => {
    const parts = raw
      .split(/[,\s]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((p) => !VALID.test(p) || p.length > 255);
    if (bad) {
      setError(`“${bad}” isn't a valid branch name.`);
      return;
    }
    const next = [...kept];
    for (const p of parts) if (!next.includes(p)) next.push(p);
    setKept(next);
    onChange(next);
    setDraft("");
    setError(null);
  };

  const remove = (branch: string) => {
    const next = kept.filter((b) => b !== branch);
    setKept(next);
    onChange(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === " ") {
      if (draft.trim()) {
        e.preventDefault();
        add(draft);
      } else if (e.key === "Enter") {
        e.preventDefault();
      }
    } else if (e.key === "Backspace" && !draft && kept.length) {
      remove(kept[kept.length - 1]!);
    }
  };

  const options: Array<{ mode: Mode; label: string; hint: string }> = [
    { mode: "default", label: "Default branch", hint: defaultBranch ? `Only ${defaultBranch}` : "The source's default branch" },
    { mode: "list", label: "Specific branches", hint: "Pick by name" },
    { mode: "all", label: "Every branch", hint: "Any branch pushed" },
  ];

  return (
    <div className="branch-input">
      <div className="segmented" role="radiogroup" aria-label="Branches to sync">
        {options.map((o) => (
          <label key={o.mode} className={cx("segmented-option", mode === o.mode && "is-on")}>
            <input type="radio" name={name} value={o.mode} checked={mode === o.mode} onChange={() => pick(o.mode)} />
            <span className="segmented-label">{o.label}</span>
            <span className="segmented-hint">{o.hint}</span>
          </label>
        ))}
      </div>

      {mode === "list" && (
        <>
          <div className={cx("chips-input", error && "has-error")} onClick={() => document.getElementById(inputId)?.focus()}>
            {kept.map((b) => (
              <span key={b} className="chip mono">
                {b}
                <button type="button" aria-label={`Remove ${b}`} onClick={() => remove(b)}>
                  <IconX size={12} />
                </button>
              </span>
            ))}
            <input
              id={inputId}
              className="chips-input-field mono"
              value={draft}
              placeholder={kept.length ? "" : "main, release/1.x"}
              onChange={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={onKeyDown}
              onBlur={() => draft.trim() && add(draft)}
              aria-label="Add branch"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          {error ? (
            <p className="field-error">{error}</p>
          ) : (
            <p className="field-hint">Press Enter or comma to add. The branch must exist on the sink fork.</p>
          )}
        </>
      )}
    </div>
  );
}
