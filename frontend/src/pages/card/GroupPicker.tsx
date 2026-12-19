import { useId } from "react";
import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, isRecommendable, lowestRecommendation, sortGroupsForPicker, variantKeyOf, type VariantOption } from "../../lib/comparison";
import { plural } from "../../lib/format";
import { formatCents } from "../../lib/money";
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
 * Two single-select controls built ONLY from backend comparison groups:
 * printing/variant first, then the conditions or grades that exist for it.
 * Each condition shows its own group's lowest price; groups are never merged.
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
          <div className={styles.printings}>
            {variants.map(v => (
              <label key={v.key} className={styles.printing}>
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
                <span>{v.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className={styles.pickGroup}>
        <legend>
          {conditionGroups.some(g => g.compatibility.isGraded) ? "Condition or grade" : "Condition"}{" "}
          <span className={styles.legendNote}>· lowest current price for each</span>
        </legend>
        <div className={styles.conditions}>
          {conditionGroups.map(g => {
            // Same rule as the price panel: only fresh, eligible offers within this one group.
            const rec = lowestRecommendation(g);
            const low = rec ? formatCents(rec.priceCents, rec.currency) : null;
            const stores = freshRetailers(g);
            return (
              <label key={g.groupKey} className={styles.condition}>
                <input type="radio" name={condName} checked={g.groupKey === selected.groupKey} onChange={() => onSelect(g.groupKey)} />
                <span className={styles.condLabel}>{conditionKeyLabel(g.compatibility)}</span>
                <span className={`num ${styles.condPrice}`}>{low ?? "No current offer"}</span>
                {rec && (
                  <span className={styles.condStores}>
                    {plural(stores, "store")}
                    {rec.basis === "DELIVERED" ? " · delivered" : ""}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
