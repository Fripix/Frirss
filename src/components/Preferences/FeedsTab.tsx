import ServerList from './servers/ServerList';
import CategoryList from './CategoryList';
import SilentFeeds from './SilentFeeds';
import OpmlBlock from './OpmlBlock';

/**
 * Section Flux — tout ce qui concerne les flux : les serveurs FreshRSS d'où
 * ils viennent, les catégories qui les rangent, et leur liste à importer ou
 * exporter. La logique des serveurs vit dans `servers/`, celle des catégories
 * dans `CategoryList` ; cette section n'est que le point de montage.
 */
export default function FeedsTab() {
  return (
    <div>
      <ServerList />
      <SilentFeeds />
      <CategoryList />
      <OpmlBlock />
    </div>
  );
}
