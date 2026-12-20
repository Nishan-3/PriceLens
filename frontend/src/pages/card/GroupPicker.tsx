import { useId, useState } from "react";
import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, isRecommendable, sortGroupsForPicker, variantKeyOf, type VariantOption } from "../../lib/comparison";
import { plural } from "../../lib/format";
import styles from "./CardPage.module.css";

interface Props {
  variants: VariantOption[];
  selected: OfferGroup;
  onSelect: (groupKey: string) => void;
}

function freshRetailers(g: OfferGroup): number {
  return new Set(g.offers.filter(isRecommendable).map(o => o.retailer.id)).size;
}

/**
 * Compact selectors built ONLY from backend comparison groups. Conditions with a current offer come
 * first; the rest sit behind one small control. Groups are never merged.
 */
export function GroupPicker({ variants, selected, onSelect }: Props) {
  const condName = useId();
  const moreId = useId();
  const [showAll, setShowAll] = useState(false);
  const selectedVariantKey = variantKeyOf(selected.compatibility);
  const current = variants.find(v => v.key === selectedVariantKey);
  const groups = current ? sortGroupsForPicker(current.groups) : [selected];
  const graded = groups.some(g => g.compatibility.isGraded);
  const withStock = groups.filter(g => freshRetailers(g) > 0 || g.groupKey === selected.groupKey);
  const rest = groups.filter(g => !withStock.includes(g));
  const visible = showAll || withStock.length === 0 ? groups : withStock;

  return (
    <div className={styles.picker}>
      {variants.length > 1 && (
        <label className={styles.printing}>
          <span className={styles.pickLabel}>Printing</span>
          <select
            value={selectedVariantKey}
            onChange={e => {
              const v = variants.find(x => x.key === e.target.value);
              if (!v) return;
              // Prefer the same condition/grade in the newly selected printing.
              const same = v.groups.find(g => conditionKeyLabel(g.compatibility) === conditionKeyLabel(selected.compatibility));
              onSelect((same ?? sortGroupsForPicker(v.groups)[0] ?? v.groups[0]!).groupKey);
            }}
          >
            {variants.map(v => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className={styles.pickGroup}>
        <legend className={styles.pickLabel}>{graded ? "Condition or grade" : "Condition"}</legend>
        <div className={styles.chips} id={moreId}>
          {visible.map(g => {
            const stores = freshRetailers(g);
            return (
              <label key={g.groupKey} className={styles.chip}>
                <input type="radio" name={condName} checked={g.groupKey === selected.groupKey} onChange={() => onSelect(g.groupKey)} />
                <span className={styles.chipBody}>
                  {conditionKeyLabel(g.compatibility)}
                  <span className={styles.chipMeta}>{stores ? plural(stores, "store") : "No offers"}</span>
                </span>
              </label>
            );
          })}
          {rest.length > 0 && withStock.length > 0 && (
            <button type="button" className={styles.more} aria-expanded={showAll} aria-controls={moreId} onClick={() => setShowAll(v => !v)}>
              {showAll ? "Fewer" : `+${rest.length} without offers`}
            </button>
          )}
        </div>
      </fieldset>
    </div>
  );
}
