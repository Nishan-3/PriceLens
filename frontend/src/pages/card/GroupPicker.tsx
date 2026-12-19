import { useId } from "react";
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
 * Compact selectors built ONLY from backend comparison groups: printing first (when there is
 * more than one), then the conditions or grades that exist for it. Groups are never merged.
 */
export function GroupPicker({ variants, selected, onSelect }: Props) {
  const variantName = useId();
  const condName = useId();
  const selectedVariantKey = variantKeyOf(selected.compatibility);
  const current = variants.find(v => v.key === selectedVariantKey);
  const conditionGroups = current ? sortGroupsForPicker(current.groups) : [selected];
  const graded = conditionGroups.some(g => g.compatibility.isGraded);

  return (
    <div className={styles.picker}>
      {variants.length > 1 && (
        <fieldset className={styles.pickGroup}>
          <legend>Printing</legend>
          <div className={styles.pills}>
            {variants.map(v => (
              <label key={v.key} className={styles.pill}>
                <input
                  type="radio"
                  name={variantName}
                  checked={v.key === selectedVariantKey}
                  onChange={() => {
                    // Prefer the same condition/grade in the newly selected printing.
                    const same = v.groups.find(g => conditionKeyLabel(g.compatibility) === conditionKeyLabel(selected.compatibility));
                    onSelect((same ?? sortGroupsForPicker(v.groups)[0] ?? v.groups[0]!).groupKey);
                  }}
                />
                <span className={styles.pillBody}>
                  <span className={styles.pillLabel}>{v.label}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className={styles.pickGroup}>
        <legend>{graded ? "Condition or grade" : "Condition"}</legend>
        <div className={styles.pills}>
          {conditionGroups.map(g => {
            const stores = freshRetailers(g);
            return (
              <label key={g.groupKey} className={styles.pill}>
                <input type="radio" name={condName} checked={g.groupKey === selected.groupKey} onChange={() => onSelect(g.groupKey)} />
                <span className={styles.pillBody}>
                  <span className={styles.pillLabel}>{conditionKeyLabel(g.compatibility)}</span>
                  <span className={styles.pillMeta}>{stores ? `${plural(stores, "store")} in stock` : "No current offer"}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
