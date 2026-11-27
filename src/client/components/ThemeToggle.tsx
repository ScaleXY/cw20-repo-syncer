import { useRef, type KeyboardEvent } from "react";
import { THEME_PREFERENCES, type ThemePreference } from "../lib/theme";
import { IconMonitor, IconMoon, IconSun } from "./icons";
import { cx } from "./ui";

const META: Record<ThemePreference, { label: string; Icon: typeof IconSun }> = {
  system: { label: "System", Icon: IconMonitor },
  light: { label: "Light", Icon: IconSun },
  dark: { label: "Dark", Icon: IconMoon },
};

interface ThemeControlProps {
  preference: ThemePreference;
  onChange: (pref: ThemePreference) => void;
}

/** Three-way System / Light / Dark switch for the sidebar. */
export function ThemeSwitch({ preference, onChange }: ThemeControlProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + THEME_PREFERENCES.length) % THEME_PREFERENCES.length;
    const pref = THEME_PREFERENCES[next];
    if (!pref) return;
    onChange(pref);
    refs.current[next]?.focus();
  };

  return (
    <div className="theme-switch">
      <span className="theme-switch-label" id="theme-switch-label">
        Appearance
      </span>
      <div className="theme-switch-track" role="radiogroup" aria-labelledby="theme-switch-label">
        {THEME_PREFERENCES.map((pref, index) => {
          const { label, Icon } = META[pref];
          const on = pref === preference;
          return (
            <button
              key={pref}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={label}
              title={label}
              tabIndex={on ? 0 : -1}
              className={cx("theme-switch-option", on && "is-on")}
              onClick={() => onChange(pref)}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              <Icon size={14} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Single button that cycles System → Light → Dark; used in the compact mobile top bar. */
export function ThemeCycleButton({ preference, onChange }: ThemeControlProps) {
  const index = THEME_PREFERENCES.indexOf(preference);
  const next = THEME_PREFERENCES[(index + 1) % THEME_PREFERENCES.length] ?? "system";
  const { label, Icon } = META[preference];
  const text = `Appearance: ${label}. Switch to ${META[next].label}.`;
  return (
    <button type="button" className="icon-btn theme-cycle" aria-label={text} title={text} onClick={() => onChange(next)}>
      <Icon />
    </button>
  );
}
