#!/bin/sh
set -e

# Identité du processus Node et du répertoire de données. Les défauts suivent la
# convention Docker la plus répandue ; PUID/PGID permettent de coller à l'hôte
# (sur UnRAID : 99/100).
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

# Port d'écoute de nginx (#33). Avec `-p hôte:80`, on choisit le port de l'hôte
# à gauche et cette variable est inutile. Elle sert quand le conteneur n'a pas
# de correspondance de ports : réseau « host », ou une IP à lui (macvlan, br0
# d'Unraid). Absente, rien ne change : 80. Une valeur invalide arrête le
# démarrage avec un message, plutôt qu'un repli silencieux sur 80.
FRIRSS_PORT="${FRIRSS_PORT:-80}"
NGINX_SITE=/etc/nginx/http.d/default.conf
case "$FRIRSS_PORT" in
  ''|0*|*[!0-9]*) port_ok=no ;;
  *) if [ "${#FRIRSS_PORT}" -le 5 ] && [ "$FRIRSS_PORT" -le 65535 ]; then port_ok=yes; else port_ok=no; fi ;;
esac
if [ "$port_ok" != yes ]; then
  echo "FriRSS: FRIRSS_PORT=$FRIRSS_PORT is not a port number (1-65535)." >&2
  exit 1
fi
# 3001 est le port interne de Node, auquel nginx envoie l'API.
if [ "$FRIRSS_PORT" = 3001 ]; then
  echo "FriRSS: FRIRSS_PORT cannot be 3001, the internal port of the backend." >&2
  exit 1
fi
# Réécrire la ligne `listen` seulement si nginx n'écoute pas déjà sur ce port :
# idempotent au redémarrage, et aucune écriture dans le cas habituel (utile
# sous `--user`, où le fichier n'est pas modifiable).
#
# Une config montée par l'utilisateur peut écrire sa ligne autrement
# (`listen 8080 default_server;`) : le `sed` ne la trouvait pas, nginx gardait
# son port, et le conteneur passait « unhealthy » sans un mot. Une telle ligne
# compte si elle écoute déjà sur FRIRSS_PORT ; sinon on le dit : arrêt si
# FRIRSS_PORT demande un autre port que 80, simple avertissement à 80 (la
# config de l'utilisateur reste maîtresse, comme avant).
if ! grep -Eq "^[[:space:]]*listen[[:space:]]+([^;[:space:]]*:)?${FRIRSS_PORT}([[:space:]]|;)" "$NGINX_SITE"; then
  if ! grep -Eq "^[[:space:]]*listen [0-9]+;$" "$NGINX_SITE"; then
    if [ "$FRIRSS_PORT" != 80 ]; then
      echo "FriRSS: cannot set FRIRSS_PORT=$FRIRSS_PORT: $NGINX_SITE has no plain 'listen <port>;' line to change (custom nginx config?). Make that file listen on $FRIRSS_PORT, or remove FRIRSS_PORT." >&2
      exit 1
    fi
    echo "FriRSS: $NGINX_SITE does not listen on port 80 and has no plain 'listen <port>;' line; its own listen settings are kept. The health check uses port 80: set FRIRSS_PORT to the port that file listens on." >&2
  elif ! sed_err=$(sed -i -E "s/^([[:space:]]*listen )[0-9]+;$/\1${FRIRSS_PORT};/" "$NGINX_SITE" 2>&1); then
    echo "FriRSS: cannot set FRIRSS_PORT=$FRIRSS_PORT in $NGINX_SITE: ${sed_err:-write failed} (is the file writable by this user?)" >&2
    exit 1
  fi
fi

# nginx d'abord, avec les privilèges qu'il a toujours eus : un master root qui
# se lie à son port (80 par défaut), et des workers abaissés au compte `nginx` par la directive
# `user` de nginx.conf. Ce sont les workers qui touchent aux données des
# requêtes. On ne cherche PAS à rendre le master non privilégié : il faudrait
# une capacité de fichier, refusée sous `no-new-privileges` ou `cap_drop: ALL`,
# et cette image casserait alors là où elle fonctionnait avant.
nginx

# Node écoute toujours sur 127.0.0.1:3001, où nginx lui envoie l'API : une
# variable PORT posée pour changer le port public le déplaçait et cassait toute
# l'API ; et en réseau « host », écouter partout exposait le 3001 sans nginx
# (limites de connexion contournables). Seul nginx a besoin de Node.
#
# Node, lui, exécute le code applicatif, analyse du contenu non fiable et détient
# la base — c'est là que root coûtait cher. Il tourne donc sans privilèges.
if [ "$(id -u)" = "0" ]; then
  # Le volume de données existe peut-être déjà, créé par une version qui
  # tournait en root : on l'adopte plutôt que d'échouer dessus.
  mkdir -p /app/data
  chown -R "$PUID:$PGID" /app/data
  # shellcheck disable=SC2086
  NODE_ENV=production PORT=3001 FRIRSS_BACKEND_HOST=127.0.0.1 exec su-exec "$PUID:$PGID" node server-dist/index.js
fi

# Déjà non privilégié (`docker run --user`) : rien à abandonner, et le chown
# échouerait. On fait confiance à l'opérateur qui a choisi cet utilisateur.
NODE_ENV=production PORT=3001 FRIRSS_BACKEND_HOST=127.0.0.1 exec node server-dist/index.js
