# Parcours Poksin

L’animateur crée une salle et partage le lien. Les participants choisissent un nom et rejoignent la salle. Chacun peut sélectionner une carte ou saisir une valeur en privé. L’animateur révèle les votes au groupe, mène la discussion et enregistre la valeur retenue. [Parcours public TeamRetro](https://planning-poker.teamretro.com/faq/)

La création, la participation et la reprise restent possibles sans compte. La salle expire 90 jours après la dernière activité. [Conservation TeamRetro](https://help.teamretro.com/article/463-planning-poker-privacy-security)

## Connexion facultative

Quand le SSO est configuré, **Se connecter avec le SSO** apparaît sur l’accueil et sur l’invitation. Après la connexion, Poksin retrouve l’invitation et utilise le prénom fourni par l’organisation. Le participant peut toujours choisir d’observer la séance. En cas de refus ou de panne, il peut réessayer ou saisir un prénom pour continuer en invité.

Sur un autre appareil, ouvrir le lien de la salle et se connecter avec le même compte restitue le siège, son rôle et son vote privé. Un prénom identique ne donne aucun droit. Les sièges invités restent liés à leur navigateur et distincts des sièges SSO. **Se déconnecter** ferme la session Poksin de ce navigateur. Une session ouverte auprès de l’organisation peut permettre une reconnexion immédiate.

Si la connexion automatique est activée, ouvrir Poksin ou une invitation déclenche le SSO sans clic. L’organisation peut demander une authentification. Une invitation qui retrouve un siège invité dans ce navigateur reprend directement la salle. Après une déconnexion volontaire, Poksin laisse choisir entre l’accès invité et une nouvelle connexion.

## Critères d’acceptation du premier parcours

1. Un animateur crée une salle et un invité la rejoint depuis un autre navigateur. Les deux voient la présence et le sujet courant.
2. En mode **Tickets** comme en mode **Libre**, chaque votant peut choisir une carte ou saisir une **Valeur libre** de 24 caractères maximum, par exemple « 2,5 » ou « XL ». Il valide avec **Voter** ou la touche Entrée. Il peut modifier ou retirer son vote avant la révélation. Les autres participants, animateur compris, voient son état de vote. Le serveur leur masque sa valeur.
3. L’animateur ajoute un ticket à la file depuis la salle pendant que la manche continue. Un titre suffit et la référence est facultative. Les cartes déjà choisies et l’élément courant restent disponibles.
4. L’animateur bascule sur **Libre** depuis la salle. Un sujet discuté à l’oral peut recevoir une estimation et une note facultative. En revenant sur **Tickets**, l’équipe retrouve la file et les estimations. Chaque brouillon reste dans le navigateur pour sa manche tant que la page est ouverte.
5. Après la révélation, l’animateur choisit parmi les cartes et les votes révélés ou saisit une autre valeur de 24 caractères maximum. Il enregistre l’estimation et peut lancer une nouvelle manche. Les invités ne peuvent pas révéler les votes ni décider de la valeur retenue.
6. Un participant qui recharge la page récupère sa place et l’état de la manche. La reconnexion conserve les droits associés à sa place.
7. L’animateur choisit un jeu de cartes. La personnalisation permet de modifier des valeurs, des libellés et l’apparence des cartes, avec aperçu.
8. Les actions de vote, d’ajout et de bascule restent accessibles au clavier et sur mobile. La révélation est animée et s’affiche sans mouvement pour les personnes qui le demandent.

Les textes, couleurs, cartes, animations et éléments de marque seront conçus pour Poksin. Le site de référence sert à comprendre le déroulement d’une estimation collaborative.

## Recette de production

`npm run build` puis `npm run test:e2e` rejouent les parcours sur un serveur isolé. Les scénarios ouvrent plusieurs contextes de navigateur pour tester l’invitation, les droits, la révélation manuelle et automatique, l’observation et l’arrivée tardive. Ils couvrent aussi la reprise après une vraie coupure du serveur avec SQLite, les brouillons lors d’une bascule de mode, les liens invalides et le clavier à 320 px. Les écrans principaux font l’objet de contrôles automatisés axe.
