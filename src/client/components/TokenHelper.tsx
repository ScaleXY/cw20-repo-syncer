import { useId, useState } from "react";
import { classicTokenUrl, fineGrainedTokenUrl, TOKEN_LIFETIME_DAYS, tokenPermissions, type TokenUse } from "../lib/githubToken";
import { IconCheck, IconExternal, IconSink, IconSource } from "./icons";
import { Button, cx } from "./ui";

interface TokenHelperProps {
  /** GitHub login the token is for; null until a valid one is entered. */
  owner: string | null;
  defaultUse: TokenUse;
}

/** Builds a GitHub link that opens the new-token page with name, owner, expiry and permissions filled in. */
export function TokenHelper({ owner, defaultUse }: TokenHelperProps) {
  const [use, setUse] = useState<TokenUse>(defaultUse);
  const titleId = useId();
  const groupId = useId();
  const none = !use.sources && !use.sinks;
  const ready = owner !== null && !none;
  const permissions = tokenPermissions(use);

  const choices: Array<{ key: keyof TokenUse; label: string; Icon: typeof IconSource }> = [
    { key: "sources", label: "Sources", Icon: IconSource },
    { key: "sinks", label: "Sinks (forks)", Icon: IconSink },
  ];

  return (
    <section className="token-helper" aria-labelledby={titleId}>
      <div>
        <h3 id={titleId} className="token-helper-title">
          Get a token from GitHub
        </h3>
        <p className="token-helper-desc">Opens GitHub's new-token page with the name, owner, expiry and permissions filled in.</p>
      </div>

      <div className="choice-row">
        <span className="choice-legend" id={groupId}>
          {owner ? (
            <>
              <span className="mono">{owner}</span> holds
            </>
          ) : (
            "This organization holds"
          )}
        </span>
        <div className="choice-group" role="group" aria-labelledby={groupId}>
          {choices.map(({ key, label, Icon }) => (
            <label key={key} className={cx("choice", use[key] && "is-on")}>
              <input type="checkbox" checked={use[key]} onChange={(e) => setUse((u) => ({ ...u, [key]: e.currentTarget.checked }))} />
              {use[key] ? <IconCheck size={14} /> : <Icon size={14} />}
              {label}
            </label>
          ))}
        </div>
      </div>

      {!none && (
        <ul className="perm-list" aria-label="Permissions the link requests">
          {permissions.map((p) => (
            <li key={p.key}>
              <span>{p.label}</span>
              <span className="mono">{p.access === "write" ? "Read and write" : "Read-only"}</span>
              <span className="muted small">{p.reason}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="token-helper-actions">
        {ready ? (
          <>
            <a className="btn btn-secondary" href={fineGrainedTokenUrl(owner, use, window.location.origin)} target="_blank" rel="noopener noreferrer">
              <IconExternal />
              <span>Create token on GitHub</span>
            </a>
            <a className="plain-link small" href={classicTokenUrl(owner, use)} target="_blank" rel="noopener noreferrer">
              or a classic token
            </a>
          </>
        ) : (
          <Button icon={<IconExternal />} disabled>
            Create token on GitHub
          </Button>
        )}
      </div>

      <p className="field-hint">
        {!owner ? (
          "Enter the organization above to build the link."
        ) : none ? (
          "Pick what this organization holds."
        ) : (
          <>
            On GitHub, choose the repositories under <strong>Repository access</strong>, generate the token, and paste it below. It expires in {TOKEN_LIFETIME_DAYS} days unless you change
            it there; your organization may need to approve it.
          </>
        )}
      </p>
    </section>
  );
}
