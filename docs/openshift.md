# Publier et déployer Poksin

## Publier une version

`package.json` fixe la version de l’application. Une étiquette Git `vX.Y.Z` correspondant à cette version, sur un commit de `main`, déclenche les contrôles CI. Une fois `poksin-ci` réussi, GitHub publie sur Docker Hub et joint `poksin-openshift.yaml` à la release GitHub. Ce manifeste désigne par digest l’image contrôlée.

Configurer `DOCKERHUB_USERNAME` dans les variables GitHub Actions et `DOCKERHUB_TOKEN` dans les secrets du dépôt. Utiliser un jeton Docker Hub dédié à la publication avec les autorisations de lecture et d’écriture. La CI publie dans le dépôt Docker Hub `poksin` du compte configuré. [Jetons Docker Hub](https://docs.docker.com/security/access-tokens/personal-access-tokens/)

## Déployer dans un projet OpenShift

Télécharger `poksin-openshift.yaml` depuis la release. Il contient le digest vérifié par la CI. Le [modèle source](../k8s/openshift/poksin.yaml) doit être rendu par la CI avant utilisation. Vérifier les conditions de mise à jour ci-dessous avant de toucher un déploiement existant. Dans une session PowerShell où `oc` est authentifié, renseigner l’URL de l’API du cluster et le namespace de destination.

```powershell
$serveur = Read-Host "URL de l’API OpenShift"
$projet = Read-Host 'Namespace du projet'
$manifeste = 'poksin-openshift.yaml'
$registre = (Read-Host "Nom d’hôte du registre du cluster, ou Entrée pour Docker Hub").Trim()

if ($registre) {
    $image = Select-String -LiteralPath $manifeste -Pattern '^\s+image:\s+docker\.io/(\S+)\s*$'
    $reference = $image.Matches[0].Groups[1].Value
    if (-not $reference -or $registre -notmatch '^[A-Za-z0-9.-]+(:[0-9]+)?$') { throw 'Image ou registre invalide.' }
    $yaml = (Get-Content -Raw -LiteralPath $manifeste).Replace("docker.io/$reference", "$registre/$reference")
    $manifeste = Join-Path ([IO.Path]::GetTempPath()) 'poksin-openshift-local.yaml'
    $yaml | Set-Content -LiteralPath $manifeste -Encoding utf8
}

$strategie = oc --server=$serveur --namespace=$projet get deployment/poksin --ignore-not-found -o 'jsonpath={.spec.strategy.type}'
if ($LASTEXITCODE -ne 0 -or ($strategie -and $strategie -ne 'RollingUpdate')) { throw 'Vérifier la première migration avant de poursuivre.' }
oc --server=$serveur --namespace=$projet apply --dry-run=server -f $manifeste
if ($LASTEXITCODE -ne 0) { throw 'Échec du dry-run OpenShift.' }
oc --server=$serveur --namespace=$projet apply -f $manifeste
if ($LASTEXITCODE -ne 0) { throw 'Échec du déploiement OpenShift.' }
oc --server=$serveur --namespace=$projet rollout status deployment/poksin --timeout=11m
if ($LASTEXITCODE -ne 0) { throw 'Le déploiement Poksin ne devient pas prêt.' }
oc --server=$serveur --namespace=$projet get route poksin -o jsonpath='{.spec.host}'
```

Pour utiliser un registre interne, saisir uniquement son nom d’hôte, sans `https://` ni chemin. La commande conserve le chemin de l’image et son digest, puis écrit le manifeste adapté dans le répertoire temporaire du poste.

Ouvrir l’hôte retourné en HTTPS. `GET /healthz` doit répondre `{"ok":true}`. Partager l’adresse HTTPS de la salle pour tester l’invitation sur deux postes. L’application utilise la Route TLS pour les cookies sécurisés et maintient le flux SSE pour synchroniser les votes.

Si le dépôt Docker Hub est privé, créer un secret de pull dans le namespace avec un accès en lecture. Lier ce secret au compte de service `poksin` avec `oc --server=$serveur --namespace=$projet secrets link poksin poksin-dockerhub --for=pull`, puis relancer le déploiement. Utiliser un jeton de pull distinct du jeton de publication GitHub Actions. [Registres privés OpenShift](https://docs.redhat.com/en/documentation/openshift_container_platform/4.20/html/images/managing-images)

## Conserver une adresse publique supplémentaire

Le manifeste générique lit la clé facultative `POKSIN_PUBLIC_URL` du ConfigMap `poksin-config`. Configurer cette valeur une fois dans le projet de destination conserve le préfixe public lors des mises à jour suivantes. Par exemple, `https://tools.example.org/poksin` permet de conserver l’accès direct à la racine et d’ajouter un accès derrière un proxy qui transmet l’hôte public et retire `/poksin`.

```powershell
oc --server=$serveur --namespace=$projet create configmap poksin-config --from-literal=POKSIN_PUBLIC_URL=https://tools.example.org/poksin --dry-run=client -o yaml | oc --server=$serveur --namespace=$projet apply -f -
```

Conserver la Route supplémentaire et les valeurs propres au déploiement dans la configuration de l’environnement, hors du dépôt applicatif public. La Route doit joindre le même Service et retirer le préfixe avant d’envoyer la requête à l’application ; avec le routeur OpenShift, utiliser l’annotation `haproxy.router.openshift.io/rewrite-target: /`. Les mises à jour ordinaires du manifeste gardent la référence au ConfigMap. L’application sélectionne le préfixe uniquement pour l’hôte exact configuré, et utilise la racine pour les autres hôtes.

## Stockage et mise à jour

Pour une instance de développement séparée, `node scripts/render-openshift.mjs IMAGE@sha256:DIGEST --dev` nomme les ressources `poksin-dev`, le volume `poksin-dev-data` et le ConfigMap facultatif `poksin-dev-config`. Vérifier les sélecteurs et le volume du rendu avant application.

Le pod réserve `1m` de CPU et `128Mi` de mémoire. Sa limite mémoire est de `384Mi`. La `LimitRange` du projet peut fixer une limite CPU par défaut.

**Première migration depuis 0.2.0 ou une version antérieure.** Ces images ignorent les présences des autres processus. Ne jamais les faire travailler simultanément avec la nouvelle image. Sauvegarder la base suivant [le guide d’exploitation](exploitation.md), vérifier la restauration sur une copie et convenir d’une fenêtre de maintenance. Une fois celle-ci autorisée, arrêter le déploiement, attendre la fin du pod et appliquer le manifeste de release après validation à blanc. Vérifier `/readyz` et la reprise d’une salle connue. Conserver le PVC. Le retour à une version sans présence partagée exige la même précaution.

**Mises à jour suivantes.** Garder une réplique et réserver la place d’un second pod pendant la mise à jour. Le volume bloc `poksin-data` de 1 Gio en ReadWriteOnce doit accepter deux montages sur le même nœud avec les verrous locaux SQLite WAL. L’affinité obligatoire place les deux pods sur ce nœud. Un stockage réseau de fichiers ou un volume ReadWriteOncePod ne convient pas. En cas de manque de ressources, conserver l’ancien pod et résoudre la contrainte de placement.

Le nouveau pod doit réussir `/readyz` pendant dix secondes avant le retrait de l’ancien. Les flux SSE se reconnectent et retrouvent le siège grâce au cookie. Vérifier le vote masqué sur deux navigateurs et les accès direct et préfixé. Les versions qui se chevauchent doivent conserver un schéma, un protocole et des ressources web compatibles. Cette stratégie ne protège pas d’une panne du nœud ou du volume.

**Passage aux votes libres.** La 0.3.0 ne comprend pas les nouveaux votes libres. Lors du premier passage en 0.4.0, attendre le retrait de l’ancien pod avant de les utiliser. Le cache `POKSIN_ASSET_CACHE` permet aux pods compatibles de servir les fichiers JS, CSS et polices des autres versions durant un remplacement. Le cookie du siège reste géré par Poksin.

Pour revenir à une version, vérifier sa compatibilité avec le schéma et les votes conservés avant d’appliquer son manifeste. Si des votes libres ont été enregistrés, conserver une version compatible et privilégier une correction. Restaurer une sauvegarde plus ancienne perdrait les votes intervenus depuis. La CI réutilise le manifeste du dépôt avec `node scripts/render-openshift.mjs IMAGE@sha256:DIGEST` pour y inscrire le digest de chaque nouvelle version.
