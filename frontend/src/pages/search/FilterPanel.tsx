import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useStats } from "../../api/queries";
import { CONDITION_LABELS, DOMAIN_LABELS, gameLabel } from "../../lib/format";
import { centsToDollarsInput, dollarsInputToCents } from "../../lib/money";
import { CONDITIONS, DOMAINS, GRADING_COMPANIES, isInStockOnly, type SearchState } from "../../lib/searchState";
import styles from "./FilterPanel.module.css";

interface Props {
  state: SearchState;
  onChange: (patch: Partial<SearchState>) => void;
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>{legend}</legend>
      {children}
    </fieldset>
  );
}

type Look = "list" | "segmented" | "pills";

/** Single-value radio set built from real radio inputs; "Any" clears the parameter. */
function RadioList<T extends string>({
  name,
  value,
  options,
  onSelect,
  anyLabel = "Any",
  look = "list",
}: {
  name: string;
  value: T | undefined;
  options: { value: T; label: string; short?: string }[];
  onSelect: (v: T | undefined) => void;
  anyLabel?: string;
  look?: Look;
}) {
  const id = useId();
  const all = [{ value: undefined, label: anyLabel } as { value: T | undefined; label: string; short?: string }, ...options];
  return (
    <div className={styles[look]}>
      {all.map(o => (
        <label key={o.value ?? "any"} className={styles.radio} htmlFor={`${id}-${o.value ?? "any"}`} title={o.short ? o.label : undefined}>
          <input
            id={`${id}-${o.value ?? "any"}`}
            type="radio"
            name={`${id}-${name}`}
            checked={value === o.value}
            onChange={() => onSelect(o.value)}
          />
          {o.short ? (
            <>
              <span aria-hidden="true">{o.short}</span>
              <span className="visually-hidden">{o.label}</span>
            </>
          ) : (
            <span>{o.label}</span>
          )}
        </label>
      ))}
    </div>
  );
}

function TextFilters({ state, onChange }: Props) {
  const [draft, setDraft] = useState({
    set: state.set ?? "",
    edition: state.edition ?? "",
    language: state.language ?? "",
    finish: state.finish ?? "",
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    const clean = (v: string) => v.trim() || undefined;
    onChange({ set: clean(draft.set), edition: clean(draft.edition), language: clean(draft.language), finish: clean(draft.finish) });
  }

  const field = (key: keyof typeof draft, label: string, placeholder: string) => (
    <label className={styles.textField}>
      <span>{label}</span>
      <input
        type="text"
        value={draft[key]}
        maxLength={200}
        placeholder={placeholder}
        onChange={e => setDraft(d => ({ ...d, [key]: e.target.value }))}
      />
    </label>
  );

  return (
    <form onSubmit={submit} className={styles.textForm}>
      {field("set", "Set", "Name or code, e.g. Base Set")}
      <div className={styles.pair}>
        {field("language", "Language", "e.g. English")}
        {field("finish", "Finish", "e.g. Holofoil")}
      </div>
      {field("edition", "Edition", "e.g. 1st Edition")}
      <button type="submit" className={styles.apply}>
        Apply
      </button>
    </form>
  );
}

function PriceFilter({ state, onChange }: Props) {
  const [min, setMin] = useState(centsToDollarsInput(state.minPriceCents ?? null));
  const [max, setMax] = useState(centsToDollarsInput(state.maxPriceCents ?? null));
  const [error, setError] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    const minC = min.trim() ? dollarsInputToCents(min) : null;
    const maxC = max.trim() ? dollarsInputToCents(max) : null;
    if ((min.trim() && minC === null) || (max.trim() && maxC === null)) {
      setError("Enter amounts like 5 or 12.50.");
      return;
    }
    if (minC !== null && maxC !== null && minC > maxC) {
      setError("Minimum must not exceed maximum.");
      return;
    }
    setError(null);
    onChange({ minPriceCents: minC ?? undefined, maxPriceCents: maxC ?? undefined });
  }

  const errorId = useId();
  return (
    <form onSubmit={submit} className={styles.priceForm} noValidate>
      <div className={styles.pair}>
        <label className={styles.textField}>
          <span>Min (USD)</span>
          <input
            inputMode="decimal"
            value={min}
            onChange={e => setMin(e.target.value)}
            placeholder="0.00"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        <label className={styles.textField}>
          <span>Max (USD)</span>
          <input
            inputMode="decimal"
            value={max}
            onChange={e => setMax(e.target.value)}
            placeholder="Any"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
      </div>
      {error && (
        <p id={errorId} className={styles.error} role="alert">
          {error}
        </p>
      )}
      <button type="submit" className={styles.apply}>
        Apply price
      </button>
    </form>
  );
}

export function FilterPanel({ state, onChange, onReset }: Props & { onReset?: () => void }) {
  const stats = useStats();
  const games = (stats.data?.games ?? [])
    .filter(g => g.itemCount > 0 && (!state.domain || g.domain === state.domain))
    .sort((a, b) => b.itemCount - a.itemCount);
  // Keep a game from the URL selectable even if stats are unavailable.
  if (state.game && !games.some(g => g.game === state.game)) {
    games.unshift({ domain: state.domain ?? "TCG", game: state.game, itemCount: 0 });
  }
  const inStock = isInStockOnly(state);

  return (
    <div className={styles.panel}>
      {onReset && (
        <div className={styles.head}>
          <h2 className={styles.title}>Filters</h2>
          <button type="button" className={styles.reset} onClick={onReset}>
            Reset
          </button>
        </div>
      )}

      <Group legend="Availability">
        <label className={styles.switchRow}>
          <span>In stock, checked in the last 24 h</span>
          <input
            type="checkbox"
            className={styles.switch}
            checked={inStock}
            onChange={e => onChange({ inStockOnly: e.target.checked ? undefined : false })}
          />
        </label>
        {!inStock && <p className={styles.hint}>Including cards with no current offer.</p>}
      </Group>

      <Group legend="Product type">
        <RadioList
          name="category"
          value={state.category}
          anyLabel="All"
          look="segmented"
          options={[
            { value: "SINGLE", label: "Singles" },
            { value: "SEALED", label: "Sealed" },
          ]}
          onSelect={v => onChange({ category: v })}
        />
      </Group>

      <Group legend="Domain">
        <RadioList
          name="domain"
          value={state.domain}
          options={DOMAINS.map(d => ({ value: d, label: DOMAIN_LABELS[d] ?? d }))}
          onSelect={v => {
            // Keep the selected game unless it belongs to a different domain.
            const gameDomain = stats.data?.games.find(g => g.game === state.game)?.domain;
            const keepGame = !v || !state.game || gameDomain === undefined || gameDomain === v;
            onChange(keepGame ? { domain: v } : { domain: v, game: undefined });
          }}
        />
      </Group>

      <Group legend="Game">
        <label className={styles.selectField}>
          <span className="visually-hidden">Game</span>
          <select value={state.game ?? ""} onChange={e => onChange({ game: e.target.value || undefined })}>
            <option value="">Any game</option>
            {games.map(g => (
              <option key={`${g.domain}-${g.game}`} value={g.game}>
                {gameLabel(g.game)}
              </option>
            ))}
          </select>
        </label>
      </Group>

      <Group legend="Condition">
        <RadioList
          name="condition"
          value={state.condition}
          look="pills"
          options={CONDITIONS.map(c => ({
            value: c,
            label: CONDITION_LABELS[c] ?? c,
            short: c === "SEALED" ? "Sealed" : c === "UNKNOWN" ? "Not stated" : c,
          }))}
          onSelect={v => onChange({ condition: v })}
        />
      </Group>

      <Group legend="Grading">
        <RadioList
          name="graded"
          value={state.isGraded === undefined ? undefined : state.isGraded ? "true" : "false"}
          look="pills"
          options={[
            { value: "false", label: "Ungraded" },
            { value: "true", label: "Graded" },
          ]}
          onSelect={v => onChange({ isGraded: v === undefined ? undefined : v === "true" })}
        />
        {state.isGraded !== false && (
          <div className={styles.pair}>
            <label className={styles.selectField}>
              <span>Grader</span>
              <select
                value={state.gradingCompany ?? ""}
                onChange={e => onChange({ gradingCompany: (e.target.value || undefined) as SearchState["gradingCompany"] })}
              >
                <option value="">Any</option>
                {GRADING_COMPANIES.map(g => (
                  <option key={g} value={g}>
                    {g === "OTHER" ? "Other" : g}
                  </option>
                ))}
              </select>
            </label>
            <GradeInput key={state.grade ?? ""} value={state.grade} onCommit={grade => onChange({ grade })} />
          </div>
        )}
      </Group>

      <Group legend="Set and printing">
        <TextFilters key={[state.set, state.edition, state.language, state.finish].join("|")} state={state} onChange={onChange} />
      </Group>

      <Group legend="Item price, USD">
        <PriceFilter key={`${state.minPriceCents}-${state.maxPriceCents}`} state={state} onChange={onChange} />
      </Group>
    </div>
  );
}

function GradeInput({ value, onCommit }: { value: string | undefined; onCommit: (v: string | undefined) => void }) {
  const [draft, setDraft] = useState(value ?? "");
  const commit = () => {
    const v = draft.trim() || undefined;
    if (v !== value) onCommit(v);
  };
  return (
    <label className={styles.textField}>
      <span>Grade</span>
      <input
        value={draft}
        maxLength={10}
        placeholder="e.g. 10"
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
      />
    </label>
  );
}
