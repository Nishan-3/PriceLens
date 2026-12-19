import { useId } from "react";
import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, lowestRecommendation, sortGroupsForPicker, variantKeyOf, type VariantOption } from "../../lib/comparison";
import { formatCents } from "../../lib/money";
import styles from "./CardPage.module.css";

interface Props {
  variants: VariantOption[];
  selected: OfferGroup;
  onSelect: (groupKey: string) => void;
}

/**
 * Two single-select controls built ONLY from backend comparison groups:
 * printing/variant first, then the conditions or grades that exist for it.
 */
export function GroupPicker({ variants, selected, onSelect }: Props) {
  const variantName = useId();
  const condName = useId();
  const selectedVariantKey = variantKeyOf(selected.compatibility);
  const current = variants.find(v => v.key === selectedVariantKey);
  const conditionGroups = current ? sortGroupsForPicker(current.groups) : [selected];

  return (
    <div className={styles.picker}>
      {variants.length > 1 && (
        <fieldset className={styles.pickGroup}>
          <legend>Printing</legend>
          <div className={styles.segments}>
            {variants.map(v => (
              <label key={v.key} className={styles.segment}>
                <input
                  type="radio"
                  name={variantName}
                  checked={v.key === selectedVariantKey}
                  onChange={() => {
                    // Prefer the same condition/grade in the newly selected printing.
                    const same = v.groups.find(
                      g => conditionKeyLabel(g.compatibility) === conditionKeyLabel(selected.compatibility),
                    );
                    onSelect((same ?? sortGroupsForPicker(v.groups)[0] ?? v.groups[0]!).groupKey);
                  }}
                />
                <span>{v.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className={styles.pickGroup}>
        <legend>Condition</legend>
        <div className={styles.segments}>
          {conditionGroups.map(g => {
            // Same rule as the price panel: only fresh, eligible offers within this one group.
            const rec = lowestRecommendation(g);
            const low = rec ? formatCents(rec.priceCents, rec.currency) : null;
            return (
              <label key={g.groupKey} className={styles.segment}>
                <input
                  type="radio"
                  name={condName}
                  checked={g.groupKey === selected.groupKey}
                  onChange={() => onSelect(g.groupKey)}
                />
                <span>
                  {conditionKeyLabel(g.compatibility)}
                  <span className={`num ${styles.segmentPrice}`}>{low ?? "No current offer"}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
