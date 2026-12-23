import { useId, useState, type FormEvent, type ReactNode } from "react";
import { isBeta } from "../../api/client";
import { useStats } from "../../api/queries";
import { CONDITION_LABELS, DOMAIN_LABELS, gameLabel } from "../../lib/format";
import { centsToDollarsInput, dollarsInputToCents } from "../../lib/money";
import { CONDITIONS, DOMAINS, GRADING_COMPANIES, isInStockOnly, type SearchState } from "../../lib/searchState";
import styles from "./FilterPanel.module.css";

interface Props {
  state: SearchState;
  onChange: (patch: Partial<SearchState>) => void;
}

/** Collapsible filter section: a real button controls the region. */
function Section({ title, defaultOpen, children }: { title: string; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>
        <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}>
          {title}
          <span aria-hidden="true" className={styles.sign}>
            {open ? "−" : "+"}
          </span>
        </button>
      </h3>
      <div id={id} className={styles.sectionBody} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

type Look = "list" | "pills";

/** Single-value choice built from real radio inputs; "Any" clears the parameter. */
function RadioList<T extends string>({
  legend,
  value,
  options,
  onSelect,
  anyLabel = "Any",
  look = "list",
}: {
  legend: string;
  value: T | undefined;
  options: { value: T; label: string }[];
  onSelect: (v: T | undefined) => void;
  anyLabel?: string;
  look?: Look;
}) {
  const id = useId();
  const all = [{ value: undefined, label: anyLabel } as { value: T | undefined; label: string }, ...options];
  return (
    <fieldset className={styles.fieldset}>
      <legend className="visually-hidden">{legend}</legend>
      <div className={styles[look]}>
        {all.map(o => (
          <label key={o.value ?? "any"} className={styles.choice}>
            <input type="radio" name={id} checked={value === o.value} onChange={() => onSelect(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const PRICE_RANGES: { key: string; label: string; min?: number; max?: number }[] = [
  { key: "u25", label: "Under $25", max: 2499 },
  { key: "25-100", label: "$25 to $100", min: 2500, max: 9999 },
  { key: "100-500", label: "$100 to $500", min: 10000, max: 49999 },
  { key: "500", label: "$500 and up", min: 50000 },
];

function PriceFilter({ state, onChange }: Props) {
  const [min, setMin] = useState(centsToDollarsInput(state.minPriceCents ?? null));
  const [max, setMax] = useState(centsToDollarsInput(state.maxPriceCents ?? null));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const quick = PRICE_RANGES.find(r => r.min === state.minPriceCents && r.max === state.maxPriceCents)?.key;
  const custom = !quick && (state.minPriceCents !== undefined || state.maxPriceCents !== undefined);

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

  return (
    <>
      <RadioList
        legend="Price range"
        value={quick ?? (custom ? "custom" : undefined)}
        anyLabel="Any price"
        options={[...PRICE_RANGES.map(r => ({ value: r.key, label: r.label })), ...(custom ? [{ value: "custom", label: "Custom range" }] : [])]}
        onSelect={v => {
          const r = PRICE_RANGES.find(x => x.key === v);
          if (v === "custom") return;
          onChange({ minPriceCents: r?.min, maxPriceCents: r?.max });
        }}
      />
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
      <p className={styles.hint}>Any in-stock offer in range.</p>
    </>
  );
}

function TextFilter({
  label,
  placeholder,
  value,
  onCommit,
}: {
  label: string;
  placeholder: string;
  value: string | undefined;
  onCommit: (v: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  return (
    <form
      className={styles.textForm}
      onSubmit={e => {
        e.preventDefault();
        onCommit(draft.trim() || undefined);
      }}
    >
      <label className={styles.textField}>
        <span>{label}</span>
        <input type="text" value={draft} maxLength={200} placeholder={placeholder} onChange={e => setDraft(e.target.value)} />
      </label>
      <button type="submit" className={styles.applySmall}>
        Apply<span className="visually-hidden"> {label.toLowerCase()}</span>
      </button>
    </form>
  );
}

export function FilterPanel({ state, onChange, onHide }: Props & { onHide?: () => void }) {
  const stats = useStats();
  const games = (stats.data?.games ?? [])
    .filter(g => g.itemCount > 0 && (!state.domain || g.domain === state.domain))
    .sort((a, b) => b.itemCount - a.itemCount);
  // Keep a game from the URL selectable even if stats are unavailable.
  if (state.game && !games.some(g => g.game === state.game)) {
    games.unshift({ domain: state.domain ?? "TCG", game: state.game, itemCount: 0 });
  }
  // The beta catalog is small: offer only the types it holds, plus the one in the URL.
  const held = stats.data?.domains;
  const domains = isBeta() && held ? DOMAINS.filter(d => d === state.domain || held.some(h => h.domain === d && h.itemCount > 0)) : DOMAINS;
  const rarities = stats.data?.rarities ?? [];
  const inStock = isInStockOnly(state);

  return (
    <div className={styles.panel}>
      {onHide && (
        <div className={styles.head}>
          <h2 className={styles.title}>Filters</h2>
          <button type="button" className={styles.hide} onClick={onHide}>
            Hide<span className="visually-hidden"> filters</span>
          </button>
        </div>
      )}

      <div className={styles.availability}>
        <label className={styles.switchRow}>
          <span>Include out-of-stock</span>
          <input
            type="checkbox"
            role="switch"
            className={styles.switch}
            checked={!inStock}
            onChange={e => onChange({ inStockOnly: e.target.checked ? false : undefined })}
          />
        </label>
      </div>

      <Section title="Game" defaultOpen>
        <RadioList
          legend="Collectible type"
          value={state.domain}
          look="pills"
          anyLabel="All"
          options={domains.map(d => ({ value: d, label: DOMAIN_LABELS[d] ?? d }))}
          onSelect={v => {
            // Keep the selected game unless it belongs to a different domain.
            const gameDomain = stats.data?.games.find(g => g.game === state.game)?.domain;
            const keepGame = !v || !state.game || gameDomain === undefined || gameDomain === v;
            onChange(keepGame ? { domain: v } : { domain: v, game: undefined });
          }}
        />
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
      </Section>

      <Section title="Product type" defaultOpen>
        <RadioList
          legend="Product type"
          value={state.category}
          look="pills"
          anyLabel="All"
          options={[
            { value: "SINGLE", label: "Singles" },
            { value: "SEALED", label: "Sealed" },
          ]}
          onSelect={v => onChange({ category: v })}
        />
      </Section>

      <Section title="Set" defaultOpen>
        <TextFilter key={state.set ?? ""} label="Set name or code" placeholder="e.g. Fossil" value={state.set} onCommit={set => onChange({ set })} />
      </Section>

      <Section title="Price" defaultOpen>
        <PriceFilter key={`${state.minPriceCents}-${state.maxPriceCents}`} state={state} onChange={onChange} />
      </Section>

      {(rarities.length > 0 || state.rarity) && (
        <Section title="Rarity" defaultOpen>
          <label className={styles.selectField}>
            <span className="visually-hidden">Rarity</span>
            <select value={state.rarity ?? ""} onChange={e => onChange({ rarity: e.target.value || undefined })}>
              <option value="">Any rarity</option>
              {state.rarity && !rarities.some(r => r.rarity === state.rarity) && <option value={state.rarity}>{state.rarity}</option>}
              {rarities.map(r => (
                <option key={r.rarity} value={r.rarity}>
                  {r.rarity}
                </option>
              ))}
            </select>
          </label>
        </Section>
      )}

      <Section title="Condition" defaultOpen={Boolean(state.condition)}>
        <RadioList
          legend="Condition"
          value={state.condition}
          look="pills"
          options={CONDITIONS.map(c => ({ value: c, label: c === "UNKNOWN" ? "Not stated" : (CONDITION_LABELS[c] ?? c) }))}
          onSelect={v => onChange({ condition: v })}
        />
      </Section>

      <Section title="Language" defaultOpen={Boolean(state.language)}>
        <TextFilter key={state.language ?? ""} label="Language" placeholder="e.g. English" value={state.language} onCommit={language => onChange({ language })} />
      </Section>

      <Section title="Finish and edition" defaultOpen={Boolean(state.finish || state.edition)}>
        <TextFilter key={`f${state.finish ?? ""}`} label="Finish" placeholder="e.g. Holofoil" value={state.finish} onCommit={finish => onChange({ finish })} />
        <TextFilter key={`e${state.edition ?? ""}`} label="Edition" placeholder="e.g. 1st Edition" value={state.edition} onCommit={edition => onChange({ edition })} />
      </Section>

      <Section title="Grading" defaultOpen={state.isGraded !== undefined || Boolean(state.gradingCompany || state.grade)}>
        <RadioList
          legend="Grading"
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
      </Section>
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
