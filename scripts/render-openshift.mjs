import { readFile } from 'node:fs/promises';

const [image, mode] = process.argv.slice(2);
const pinnedImage =
  /^(?:[a-z0-9][a-z0-9.-]*(?::[0-9]+)?\/)?(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)+poksin@sha256:[a-f0-9]{64}$/;
if (
  process.argv.length > 4 ||
  (mode !== undefined && mode !== '--dev') ||
  !pinnedImage.test(image ?? '')
) {
  console.error(
    'Usage : node scripts/render-openshift.mjs registre/espace/poksin@sha256:<digest> [--dev]',
  );
  process.exitCode = 2;
} else {
  const template = await readFile(new URL('../k8s/openshift/poksin.yaml', import.meta.url), 'utf8');
  const imageField = /^([ \t]+image: )(\S+)(?=\r?$)/gm;
  const fields = [...template.matchAll(imageField)];
  if (fields.length !== 1 || fields[0][2] !== 'POKSIN_RELEASE_IMAGE') {
    throw new Error('Le modèle doit contenir un emplacement pour l’image de release.');
  }
  const rendered = template.replace(imageField, (_, prefix) => prefix + image);
  // Isoler les noms, sélecteurs et le PVC sans modifier le dépôt d'image ni les chemins SQLite.
  const resourceName =
    /^([ \t]+(?:name|app\.kubernetes\.io\/name|serviceAccountName|claimName): )poksin(-data|-config)?(?=\r?$)/gm;
  process.stdout.write(
    mode === '--dev' ? rendered.replace(resourceName, '$1poksin-dev$2') : rendered,
  );
}
