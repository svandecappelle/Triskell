import { readFileSync } from 'node:fs';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { DOCS, menu, REPOSITORY, slug } from './docs.mjs';

const BASE = '/Triskell/';
const logo = `data:image/svg+xml;base64,${readFileSync(`${DOCS}assets/logo.svg`).toString('base64')}`;

/** Le menu suit le sommaire de docs/<langue>/index.md : rien n'est à répéter ici. */
const sidebar = (language: 'fr' | 'en'): DefaultTheme.SidebarItem[] =>
  menu(language).map((g) => ({ text: g.text, items: g.pages.map((p) => ({ text: p.text, link: `/${p.page.replace(/\.md$/, '')}` })) }));
const editLink = (text: string) => ({ pattern: `${REPOSITORY}/edit/main/docs/:path`, text });

export default defineConfig({
  title: 'Triskell',
  base: BASE,
  // docs/README.md, lu sur GitHub, sert de page de choix de la langue.
  rewrites: { 'README.md': 'index.md' },
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: `https://svandecappelle.github.io${BASE}` },
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: logo }]],
  markdown: { anchor: { slugify: slug }, languageAlias: { hurl: 'http' } },
  transformHead: ({ page }) =>
    page === 'index.md' ? [['script', {}, `location.replace(/^fr\\b/i.test(navigator.language) ? '${BASE}fr/' : '${BASE}en/')`]] : [],
  themeConfig: {
    logo,
    socialLinks: [{ icon: 'github', link: REPOSITORY }],
    search: {
      provider: 'local',
      options: {
        locales: {
          fr: {
            translations: {
              button: { buttonText: 'Rechercher', buttonAriaLabel: 'Rechercher' },
              modal: {
                displayDetails: 'Afficher les détails',
                resetButtonTitle: 'Effacer la recherche',
                backButtonTitle: 'Fermer la recherche',
                noResultsText: 'Aucun résultat pour',
                footer: { selectText: 'ouvrir', navigateText: 'parcourir', closeText: 'fermer' },
              },
            },
          },
        },
      },
    },
  },
  locales: {
    fr: {
      label: 'Français',
      lang: 'fr',
      link: '/fr/',
      themeConfig: {
        logoLink: `${BASE}fr/`,
        nav: [{ text: 'Installer', link: '/fr/getting-started/installation' }, { text: 'Versions', link: `${REPOSITORY}/releases` }],
        sidebar: { '/fr/': sidebar('fr') },
        editLink: editLink('Modifier cette page sur GitHub'),
        outline: { label: 'Sur cette page', level: [2, 3] },
        docFooter: { prev: 'Page précédente', next: 'Page suivante' },
        lastUpdated: { text: 'Mis à jour le' },
        langMenuLabel: 'Changer de langue',
        returnToTopLabel: 'Haut de la page',
        sidebarMenuLabel: 'Menu',
        skipToContentLabel: 'Aller au contenu',
        darkModeSwitchLabel: 'Apparence',
        lightModeSwitchTitle: 'Passer au thème clair',
        darkModeSwitchTitle: 'Passer au thème sombre',
        notFound: { title: 'Page introuvable', quote: 'Cette adresse ne mène à aucune page de la documentation.', linkText: 'Retour à l’accueil', linkLabel: 'Retour à l’accueil', link: '/fr/' },
      },
    },
    en: {
      label: 'English',
      lang: 'en',
      link: '/en/',
      themeConfig: {
        logoLink: `${BASE}en/`,
        nav: [{ text: 'Install', link: '/en/getting-started/installation' }, { text: 'Releases', link: `${REPOSITORY}/releases` }],
        sidebar: { '/en/': sidebar('en') },
        editLink: editLink('Edit this page on GitHub'),
        outline: { level: [2, 3] },
      },
    },
  },
});
