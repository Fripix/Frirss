import { useTranslation } from 'react-i18next';
import { useUiStore } from '../../stores/uiStore';
import { SWIPE_ACTIONS } from '../../lib/swipeActions';
import { PrefRow, Segmented } from './prefsUi';

/** Ce que fait le balayage d'un article, un choix par sens. */
export default function SwipeSettings() {
  const { t } = useTranslation();
  const actions = useUiStore((s) => s.swipeActions);
  const setSwipeAction = useUiStore((s) => s.setSwipeAction);
  return (['left', 'right'] as const).map((side) => (
    <PrefRow
      key={side}
      stacked
      label={t(`preferences.swipe.${side}`)}
      hint={side === 'left' ? t('preferences.swipe.hint') : undefined}
      control={
        <Segmented
          label={t(`preferences.swipe.${side}`)}
          value={actions[side]}
          onChange={(action) => setSwipeAction(side, action)}
          options={SWIPE_ACTIONS.map((value) => ({ value, label: t(`preferences.swipe.${value}`) }))}
        />
      }
    />
  ));
}
