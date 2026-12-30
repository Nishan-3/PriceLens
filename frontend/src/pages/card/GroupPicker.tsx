import { useId } from "react";
import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, groupStores, sortGroupsForPicker, variantKeyOf, type VariantOption } from "../../lib/comparison";
import { plural } from "../../lib/format";
import styles from "./CardPage.module.css";

interface Props {
  variants: VariantOption[];
  selected: OfferGroup;
  onSelect: (groupKey: string) => void;
}

/** Printing and condition selectors built ONLY from backend comparison groups; groups are never merged. */
export function GroupPicker({ variants, selected, onSelect }: Props) {
  const name = useId();
  const selectedKey = variantKeyOf(selected.compatibility);
  const groups = sortGroupsForPicker(variants.find(v => v.key === selectedKey)?.groups ?? [selected]);

  // One printing in one condition is a fact, not a choice.
  if (variants.length <= 1 && groups.length <= 1) {
    const { finish, language } = selected.compatibility;
    return <p className={styles.only}>{[conditionKeyLabel(selected.compatibility), finish, language].filter(Boolean).join(" · ")}</p>;
  }

  return (
    <div className={styles.picker}>
      {variants.length > 1 && (
        <label className={styles.printing}>
          <span className={styles.pickLabel}>Printing</span>
          <select
            value={selectedKey}
            onChange={e => {
              const v = variants.find(x => x.key === e.target.value);
              if (!v) return;
              // Keep the same condition or grade in the newly selected printing when it exists.
              const same = v.groups.find(g => conditionKeyLabel(g.compatibility) === conditionKeyLabel(selected.compatibility));
              onSelect((same ?? sortGroupsForPicker(v.groups)[0]!).groupKey);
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
        <legend className={styles.pickLabel}>{groups.some(g => g.compatibility.isGraded) ? "Condition or grade" : "Condition"}</legend>
        <div className={styles.chips}>
          {groups.map(g => (
            <label key={g.groupKey} className={styles.chip}>
              <input type="radio" name={name} checked={g.groupKey === selected.groupKey} onChange={() => onSelect(g.groupKey)} />
              <span className={styles.chipBody}>
                {conditionKeyLabel(g.compatibility)}
                <span className={styles.chipMeta} aria-label={plural(groupStores(g), "store")}>
                  {groupStores(g)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
