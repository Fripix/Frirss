import { useCallback, useMemo } from 'react';
import { useFeedStore } from '../../stores/feedStore';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import { nameOwners } from '../../lib/labelNames';

/**
 * Renommer et supprimer une étiquette, avec tout ce qui la suit : sa couleur, sa
 * place dans l'ordre choisi, son nom de catégorie enregistrée. Une seule écriture
 * pour les Préférences et pour le menu de la barre latérale.
 */
export function useLabelEdits() {
  const labels = useFeedStore((s) => s.labels);
  const categoryIds = useFeedStore((s) => s.categoryIds);
  const folderIds = useFeedStore((s) => s.folderIds);
  const renameLabel = useFeedStore((s) => s.renameLabel);
  const deleteLabel = useFeedStore((s) => s.deleteLabel);
  const followSavedCategory = useUiStore((s) => s.followSavedCategory);
  const setLabelOrder = useUiStore((s) => s.setLabelOrder);
  const removeLabelColor = useThemeStore((s) => s.removeLabelColor);
  const renameLabelColor = useThemeStore((s) => s.renameLabelColor);

  // Étiquettes et catégories partagent un seul espace de noms (voir
  // `labelNames.ts`) : un nom pris est refusé avant l'envoi, avec son motif.
  const owners = useMemo(() => nameOwners({ labels, categoryIds, folderIds }), [labels, categoryIds, folderIds]);

  // La couleur et la place dans l'ordre personnalisé suivent le nouvel
  // identifiant : l'étiquette renommée partait en bas de la liste. L'ordre est
  // relu ici, après l'envoi : un autre appareil a pu l'écrire entre-temps.
  const followRename = useCallback((oldId: string, newId: string) => {
    renameLabelColor(oldId, newId);
    followSavedCategory(oldId, newId);
    const order = useUiStore.getState().labelOrder;
    if (oldId === newId || !order.includes(oldId)) return;
    setLabelOrder(order.filter((id) => id !== newId).map((id) => (id === oldId ? newId : id)));
  }, [renameLabelColor, followSavedCategory, setLabelOrder]);

  /**
   * Renomme ; faux si FreshRSS a refusé. `onDone` reçoit l'identifiant d'après
   * (l'ancien si refusé) avant que l'appelant ne referme son champ : c'est là que
   * se dit où ira le focus.
   */
  const rename = useCallback(async (oldId: string, newName: string, onDone?: (labelId: string) => void): Promise<boolean> => {
    const ok = await renameLabel(oldId, newName);
    const newId = ok ? `user/-/label/${newName.trim()}` : oldId;
    if (ok) followRename(oldId, newId);
    onDone?.(newId);
    return ok;
  }, [renameLabel, followRename]);

  const remove = useCallback(async (labelId: string): Promise<boolean> => {
    const ok = await deleteLabel(labelId);
    if (ok) { removeLabelColor(labelId); followSavedCategory(labelId, null); }
    return ok;
  }, [deleteLabel, removeLabelColor, followSavedCategory]);

  return { owners, rename, remove };
}
