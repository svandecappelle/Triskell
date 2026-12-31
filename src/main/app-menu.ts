/**
 * Entrée de Triskell dans le menu des applications, pour l'AppImage : rien ne l'y ajoute, et sans elle GNOME ne montre pas l'icône.
 * Écrite dans le dossier personnel, à la demande de l'utilisateur seulement. Les paquets installés ont déjà la leur.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, homedir, isAbsolute, join, realpath } from './paths';
import { tr } from '../shared/i18n';

/** Fichier de l'AppImage d'où tourne Triskell. */
export function runningAppImage(): string | null {
  // Un terminal lancé depuis une autre AppImage transmet aussi ces variables.
  const { APPIMAGE, APPDIR } = process.env;
  // Chemins réels : avec un TMPDIR fini par « / », APPDIR contient « // ».
  return APPIMAGE && APPDIR && existsSync(APPDIR) && realpath(process.execPath).startsWith(`${realpath(APPDIR)}/`) ? APPIMAGE : null;
}

/** Reconnaît nos entrées, et garde le chemin sans avoir à défaire les échappements. */
const MARK = 'X-Triskell-AppImage';

/** Contenu de l'entrée ; `Exec` a deux niveaux d'échappement : les guillemets, puis la valeur elle-même. */
export function desktopEntry(image: string, icon: string): string {
  // « % » : GNOME ignore l'entrée, même quand il est doublé comme le veut la norme.
  if (/[\0-\x1f\x7f%]/.test(image)) throw new Error(tr`Le chemin de l’AppImage contient un caractère que le menu n’accepte pas, comme « % » : renommez-la`);
  const value = (text: string) => text.replaceAll('\\', '\\\\');
  const quoted = `"${image.replace(/["`$\\]/g, '\\$&')}"`;
  return `[Desktop Entry]
Type=Application
Name=Triskell
Comment=IDE pour Go, Python et Perl
Exec=${value(quoted)}
TryExec=${value(image)}
Icon=${value(icon)}
Terminal=false
Categories=Development;IDE;
StartupWMClass=triskell
${MARK}=${encodeURI(image)}
`;
}

/** `image` : l'AppImage en cours, ou null ; `icon` : l'image livrée avec Triskell. */
export function createAppMenu(image: string | null, icon: string, data = process.env.XDG_DATA_HOME) {
  // La norme ignore un chemin relatif.
  const base = data && isAbsolute(data) ? data : join(homedir(), '.local/share');
  // Sous Wayland, la fenêtre n'est reliée à son entrée que par ce nom : le « desktopName » de package.json.
  const entry = join(base, 'applications/triskell.desktop');
  const picture = join(base, 'icons/triskell.png');

  /** AppImage visée par notre entrée ; null : aucune entrée. */
  function target(): string | null {
    if (!existsSync(entry)) return null;
    const found = new RegExp(`^${MARK}=(.*)$`, 'm').exec(readFileSync(entry, 'utf8'))?.[1];
    if (!found) throw new Error(tr`${entry} n’a pas été créé par Triskell : il n’est pas touché`);
    return decodeURI(found);
  }

  async function write(): Promise<void> {
    const text = desktopEntry(image!, picture);
    await mkdir(dirname(picture), { recursive: true });
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(picture, readFileSync(icon));
    // Posée d'un coup : le bureau surveille ce dossier et lirait un fichier incomplet.
    const draft = `${entry}.nouvelle`;
    try {
      await writeFile(draft, text);
      await rename(draft, entry);
    } catch (e) {
      await rm(draft, { force: true });
      throw e;
    }
  }

  const needed = () => {
    if (!image) throw new Error(tr`Seule l’AppImage a besoin de cette commande : un paquet installé est déjà dans le menu des applications`);
  };
  return {
    supported: !!image,
    /** Au démarrage : suit une AppImage déplacée ou renommée. Si l'ancienne existe encore, l'utilisateur a choisi celle-là. */
    async refresh(): Promise<void> {
      if (!image) return;
      const before = target();
      if (before === null || (before !== image && existsSync(before))) return;
      if (readFileSync(entry, 'utf8') !== desktopEntry(image, picture) || !existsSync(picture) || !readFileSync(picture).equals(readFileSync(icon))) await write();
    },
    methods: {
      appMenuSupported: (): boolean => !!image,
      async appMenuAdd(): Promise<void> {
        needed();
        target();
        await write();
      },
      /** Faux s'il n'y avait rien à retirer. */
      async appMenuRemove(): Promise<boolean> {
        needed();
        if (target() === null) return false;
        await rm(entry);
        await rm(picture, { force: true });
        return true;
      },
    },
  };
}
