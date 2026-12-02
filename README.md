# Mes Dépenses

Suivi de l'équilibre de mes comptes (LCL, Boursobank, Revolut), en **site web** et en **application Android (APK)**.

**Les données restent sur l'appareil.** Il n'y a aucun serveur : tout est enregistré dans le stockage local du navigateur ou de l'application. Ce dépôt ne contient que le code, jamais de chiffres personnels.

## Fonctionnalités

- **3 comptes** : LCL (salaire, dividendes), Boursobank (crédit immo, voiture), Revolut (quotidien). Noms, usages et soldes de départ modifiables dans ⚙︎.
- **Alimenter / Retirer** sur chaque compte, avec un motif et une catégorie. **Virement** entre comptes.
- **Provisions** : enveloppes mises de côté (impôts, vacances…) avec objectif et échéance. L'argent reste sur le compte mais n'est plus compté comme disponible. « Utiliser » enregistre la dépense payée par la provision, « Libérer » la remet dans le disponible.
- **Mouvements programmés** : retraits ou virements réguliers d'un compte vers un autre (une seule fois à une date donnée, ou chaque mois jusqu'à chaque année avec jour et mois de départ). En mode ⟳ automatique ils sont enregistrés tout seuls à leur date, y compris ceux des mois où l'appli n'a pas été ouverte ; sinon bouton « Payer ».
- **Historique par mois** : choix du mois, bilan par compte (entrées, sorties, variation, solde en fin de mois) et détail des mouvements.
- **Alertes** : « solde (ou disponible) inférieur à X € sur tel compte », avec notification (notifications Android dans l'APK, notifications du navigateur sur le site) et bandeau en haut de l'appli. Pas de serveur : la vérification se fait quand l'appli est ouverte ou revient au premier plan.
- **Budgets mensuels** par catégorie, avec barre de progression, repère du jour et alerte de rythme.
- **Analyses** : dépenses par catégorie du mois, évolution du solde total sur 12 mois, projection fin de mois / mois prochain avec les mouvements programmés (y compris les entrées régulières comme le salaire).
- **Historique** : recherche (motif, catégorie, montant…) et modification d'un mouvement.
- **Export CSV** des mouvements (ouvrable dans Excel) et rappel de sauvegarde. Dans l'APK, les exports passent par le menu Partager (Drive, Fichiers…).
- **Migration sans perte** : à chaque évolution du format, une copie intacte des données est gardée sur l'appareil (`mesdepenses.v1.avant-vN`).
- **Dashboard « Ce qu'il me reste »** en bas : par compte et au total, solde moins provisions moins charges restant à payer ce mois, plus les entrées / sorties du mois.
- **Sauvegarde** : export / import d'un fichier JSON. **Import de votre fichier Excel** d'équilibre : les « Dépenses mensuelles » deviennent des charges et les montants négatifs de « Dettes » des provisions à constituer. Le fichier est lu localement (la librairie de lecture Excel est téléchargée à ce moment-là).

## Site web (GitHub Pages)

1. Ouvrir **Settings → Pages** du dépôt.
2. *Source* : **Deploy from a branch**.
3. *Branch* : **main**, dossier **/docs**, puis **Save**.
4. Le site est en ligne après une minute environ à l'adresse `https://hamzabenazouz.github.io/MesDepenses/`.

Le site est aussi une PWA : sur Android, Chrome propose « Installer l'application », et il fonctionne hors ligne.

> Les données du site et celles de l'APK sont séparées (chaque appli a son propre stockage). Pour passer de l'un à l'autre : ⚙︎ → Exporter, puis Importer de l'autre côté.

## Application Android (APK)

L'APK est construite automatiquement par GitHub Actions (workflow **APK Android**) avec [Capacitor](https://capacitorjs.com/), à partir du même code que le site (`docs/`).

- À chaque modification sur `main`, une **release** est publiée avec `MesDepenses.apk` : onglet **Releases** du dépôt.
- Sur le téléphone : télécharger `MesDepenses.apk`, l'ouvrir, autoriser « Installer des applications inconnues » pour le navigateur si Android le demande.

### Mises à jour automatiques

L'application se met à jour toute seule, sans retélécharger l'APK :

- À l'ouverture (et au plus une fois par heure ensuite), elle interroge la dernière release GitHub.
- Si seul le contenu a changé (cas habituel), elle télécharge `www.zip` (vérifié par empreinte SHA-256) et l'applique au prochain lancement, ou tout de suite avec « Redémarrer maintenant ». Les données locales sont conservées.
- Si la partie native a changé (nouveau plugin Android), un bandeau propose « Installer » : Android affiche alors son écran d'installation habituel (obligatoire hors Play Store).
- ⚙︎ → Application → « Rechercher une mise à jour » pour vérifier à la main.

Le module utilisé est [`@capgo/capacitor-updater`](https://github.com/Cap-go/capacitor-updater) en mode manuel : aucun service tiers, aucune statistique envoyée (seul GitHub est contacté).

### Signature (indispensable pour les mises à jour complètes)

Sans configuration, l'APK est signée avec une clé de debug différente à chaque build : Android refuse alors d'installer la nouvelle version par-dessus l'ancienne, et il faut désinstaller (ce qui **efface les données** : exportez d'abord). Pour des mises à jour sans perte, créez une clé une fois :

```bash
keytool -genkeypair -v -keystore mesdepenses.jks -alias mesdepenses -storetype PKCS12 \
  -keyalg RSA -keysize 2048 -validity 10000 -storepass mesdepenses-android
base64 -w0 mesdepenses.jks   # sur macOS : base64 -i mesdepenses.jks
```

Puis dans **Settings → Secrets and variables → Actions**, ajoutez un seul secret `ANDROID_KEYSTORE_BASE64` contenant le texte base64. C'est le fichier de clé qui est confidentiel ; l'alias `mesdepenses` et le mot de passe `mesdepenses-android` sont utilisés par défaut (surchargeables avec les secrets `ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_PASSWORD`).

Gardez `mesdepenses.jks` en lieu sûr et ne le committez jamais.

### Construire en local (facultatif)

```bash
npm ci
npx cap sync android
cd android && ./gradlew assembleDebug   # nécessite Android Studio / SDK
```

## Structure

```
docs/                 le site (HTML/CSS/JS sans dépendance), servi par GitHub Pages
android/              projet Android généré par Capacitor
assets/               icônes source de l'application
capacitor.config.json
.github/workflows/    build de l'APK
```
