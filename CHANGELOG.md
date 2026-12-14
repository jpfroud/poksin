# Versions de Poksin

## 0.5.0

- Activer la connexion unique avec OpenID Connect et choisir si elle démarre automatiquement à l’ouverture de Poksin.
- Retrouver sa place dans une salle depuis un autre navigateur avec le même compte et conserver la destination des invitations après la connexion.
- Garder la possibilité de participer en invité et de se déconnecter sans relancer immédiatement la connexion.

## 0.4.0

- Voter avec une valeur libre, la modifier ou l’annuler sans changer le jeu de cartes. Seul le votant la voit avant la révélation.
- Saisir librement l’estimation retenue ou reprendre une suggestion issue des cartes et des votes révélés.
- Reconnecter les navigateurs lors du retrait d’un pod et conserver les ressources web des trois dernières versions sur le volume partagé.
- Isoler le déploiement de développement, sa configuration et ses données avec le rendu `--dev`.

## 0.3.0

- Partager les présences entre deux processus sur le même nœud pour que la révélation automatique attende tous les votants, y compris lors d’une reconnexion.
- Vérifier la disponibilité de l’accueil et de la base avec `/readyz` avant le retrait du pod précédent.
- Permettre les mises à jour progressives entre versions compatibles sur un volume bloc partagé localement. Pour la première migration depuis une version antérieure à 0.3.0, suivre le [guide de mise à jour](docs/openshift.md#stockage-et-mise-à-jour) et arrêter l’ancien serveur avant de démarrer le nouveau.

## 0.2.0

- Ouvrir une même salle à son adresse directe ou derrière un reverse proxy avec préfixe, en conservant les invitations, les votes en direct et la reconnexion.
- Conserver la configuration de l’adresse publique supplémentaire lors des mises à jour OpenShift, avec l’accès à la racine par défaut.

## 0.1.0

- Salles d’estimation par lien, votes privés, révélation et personnalisation des cartes.
- Ajout de tickets en cours de vote et bascule Tickets/Libre avec reprise de la manche et du brouillon.
- Persistance SQLite et reconnexion automatique. Tests de production multijoueurs et de redémarrage.
- Image Docker Hub versionnée et manifeste OpenShift épinglé au digest de l’image vérifiée.
