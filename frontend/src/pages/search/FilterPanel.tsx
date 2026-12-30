import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useSummary } from "../../api/queries";
import { CONDITION_LABELS, PRINTING_LABELS, formatCount, gameLabel } from "../../lib/format";
import { centsToDollarsInput, dollarsInputToCents } from "../../lib/money";
import { CONDITIONS, GRADERS, PRINTINGS, viewOf, type SearchState } from "../../lib/searchState";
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
  { key: "u5", label: "$5 and under", max: 500 },
  { key: "5-25", label: "$5 to $25", min: 500, max: 2500 },
  { key: "25-100", label: "$25 to $100", min: 2500, max: 10000 },
  { key: "100-500", label: "$100 to $500", min: 10000, max: 50000 },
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
    </>
  );
}

function TextFilter({
  suggestions,
  label,
  placeholder,
  value,
  onCommit,
}: {
  /** Set names on the page now, offered while typing. */
  suggestions: string[];
  label: string;
  placeholder: string;
  value: string | undefined;
  onCommit: (v: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const listId = useId();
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
        <input type="text" list={listId} value={draft} maxLength={200} placeholder={placeholder} onChange={e => setDraft(e.target.value)} />
        <datalist id={listId}>
          {suggestions.map(s => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <button type="submit" className={styles.applySmall}>
        Apply<span className="visually-hidden"> {label.toLowerCase()}</span>
      </button>
    </form>
  );
}

function Switch({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: (on: boolean) => void }) {
  return (
    <label className={styles.switchRow}>
      <span>{label}</span>
      <input type="checkbox" role="switch" className={styles.switch} checked={checked} onChange={e => onToggle(e.target.checked)} />
    </label>
  );
}

export function FilterPanel({ state, sets, onChange, onHide }: Props & { sets: string[]; onHide?: () => void }) {
  const summary = useSummary();
  const shop = viewOf(state) === "priced" ? summary.data?.shop : undefined;
  const priced = shop && new Map(shop.games.map(g => [`${g.domain} ${g.game}`, g.priced]));
  const games = (summary.data?.games ?? []).map(g => ({ ...g, products: priced ? (priced.get(`${g.domain} ${g.game}`) ?? 0) : g.products })).filter(g => g.products > 0).filter(g => !state.domain || g.domain === state.domain);
  // Keep a game from the URL selectable even if the summary is unavailable.
  if (state.game && !games.some(g => g.game === state.game)) {
    games.unshift({ domain: state.domain ?? "TCG", game: state.game, products: 0, sealed: 0 });
  }
  // A game can appear under two domains; one option per game is enough.
  // Leave out choices that can only lead to an empty page.
  const conditions = [...CONDITIONS, ...GRADERS].filter(c => !summary.data?.shop || summary.data.shop.conditions.includes(c) || c === state.condition);
  const printings = PRINTINGS.filter(p => !shop || p === "FOIL" || p === state.printing);
  const options = games.filter((g, i) => games.findIndex(x => x.game === g.game) === i);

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
        {/* Stores are checked about once a day, so at times nothing counts as in stock. A switch that finds nothing is left out. */}
        {(state.inStock || summary.data?.inStock.length !== 0) && <Switch label="In stock today" checked={state.inStock === true} onToggle={on => onChange({ inStock: on ? true : undefined })} />}
        {(summary.data?.multiStoreCards !== 0 || state.minStores !== undefined) && (
          <Switch label="2 or more stores" checked={state.minStores !== undefined} onToggle={on => onChange({ minStores: on ? 2 : undefined })} />
        )}
      </div>

      <Section title="Game" defaultOpen>
        <label className={styles.selectField}>
          <span className="visually-hidden">Game</span>
          <select value={state.game ?? ""} onChange={e => onChange({ game: e.target.value || undefined })}>
            <option value="">Any game</option>
            {options.map(g => (
              <option key={g.game} value={g.game}>
                {gameLabel(g.game)}
                {g.products > 0 && ` (${formatCount(g.products)})`}
              </option>
            ))}
          </select>
        </label>
      </Section>

      <Section title="Type" defaultOpen>
        <RadioList
          legend="Type"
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

      <Section title="Price" defaultOpen>
        <PriceFilter key={`${state.minPriceCents}-${state.maxPriceCents}`} state={state} onChange={onChange} />
      </Section>

      <Section title="Condition" defaultOpen={Boolean(state.condition)}>
        <RadioList
          legend="Condition"
          value={state.condition}
          look="pills"
          options={conditions.map(c => ({ value: c, label: CONDITION_LABELS[c] ?? c }))}
          onSelect={v => onChange({ condition: v })}
        />
      </Section>

      <Section title="Printing" defaultOpen={Boolean(state.printing)}>
        <RadioList
          legend="Printing"
          value={state.printing}
          look="pills"
          options={printings.map(p => ({ value: p, label: PRINTING_LABELS[p] ?? p }))}
          onSelect={v => onChange({ printing: v })}
        />
      </Section>

      <Section title="Set" defaultOpen={Boolean(state.set)}>
        <TextFilter key={state.set ?? ""} suggestions={sets} label="Set name or code" placeholder="e.g. Fossil" value={state.set} onCommit={set => onChange({ set })} />
      </Section>
    </div>
  );
}
