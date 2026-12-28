import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'HapiX',
  description: 'Build and run a self-hosted control panel for coding agents',
  base: '/docs/',
  // Developer notes for the native apps; linked from ios/ and android/ READMEs, not published.
  srcExclude: ['native-chat-scrolling.md', 'native-chat-scroll-profile.md', 'performance/**'],

  head: [
    ['link', { rel: 'icon', href: '/docs/favicon.ico' }],
  ],

  themeConfig: {
    logo: '/logo.svg',

    nav: [
      { text: 'Quick Start', link: '/guide/quick-start' },
      { text: 'Contribute', link: 'https://github.com/reasonss1/HapiX/blob/main/CONTRIBUTING.md' }
    ],

    sidebar: [
      {
        text: 'Get Started',
        items: [
          { text: 'Quick Start', link: '/guide/quick-start' },
          { text: 'Installation', link: '/guide/installation' },
          { text: 'Authentication', link: '/guide/authentication' },
          { text: 'Native Apps', link: '/guide/native-apps' },
          { text: 'PWA', link: '/guide/pwa' }
        ]
      },
      {
        text: 'Guide',
        items: [
          { text: 'How it Works', link: '/guide/how-it-works' },
          { text: 'Session List', link: '/guide/session-list' },
          { text: 'Composer', link: '/guide/composer' },
          { text: 'Plugins, Skills and To Do', link: '/guide/plugins' },
          { text: 'Conversation History', link: '/guide/conversation-history' },
          { text: 'Import Local Sessions', link: '/guide/import-local-sessions' },
          { text: 'Peer Sessions', link: '/guide/peer-sessions' },
          { text: 'Session-attached jobs', link: '/guide/session-jobs' },
          { text: 'Usage & Quotas', link: '/guide/usage-and-quotas' },
          { text: 'Voice Assistant', link: '/guide/voice-assistant' },
          { text: 'Why HAPI', link: '/guide/why-hapi' },
          { text: 'FAQ', link: '/guide/faq' }
        ]
      },
      {
        text: 'Agents',
        items: [
          { text: 'Agents', link: '/guide/agents' },
          { text: 'Codex Shared Sessions', link: '/guide/codex-shared-sessions' }
        ]
      },
      {
        text: 'Advanced',
        items: [
          { text: 'CLI Reference', link: '/guide/cli-reference' },
          { text: 'Configuration', link: '/guide/configuration' },
          { text: 'Namespace', link: '/guide/namespace' },
          { text: 'Deployment', link: '/guide/deployment' },
          { text: 'Notifications', link: '/guide/notifications' }
        ]
      },
      {
        text: 'Development',
        items: [
          { text: 'Build from source', link: '/guide/installation#build-hapix-from-source' },
          { text: 'Contributing', link: 'https://github.com/reasonss1/HapiX/blob/main/CONTRIBUTING.md' },
          { text: '二次开发指南', link: 'https://github.com/reasonss1/HapiX/blob/main/DEVELOPMENT.md' },
          { text: '插件开发', link: 'https://github.com/reasonss1/HapiX/blob/main/PLUGIN_DEVELOPMENT.md' }
        ]
      },
      {
        text: 'API',
        items: [
          { text: 'Native Companion Contract', link: '/api/native-companion-contract' },
          {
            text: 'Client contract',
            items: [
              { text: 'Overview', link: '/api/client-contract/' },
              { text: 'Auth', link: '/api/client-contract/auth' },
              { text: 'REST', link: '/api/client-contract/rest' },
              { text: 'SSE', link: '/api/client-contract/sse' },
              { text: 'Pagination', link: '/api/client-contract/pagination' },
              { text: 'Messages', link: '/api/client-contract/messages' },
              { text: 'Read state', link: '/api/client-contract/read-state' },
              { text: 'Errors', link: '/api/client-contract/errors' }
            ]
          }
        ]
      }
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/reasonss1/HapiX' }
    ],

    footer: {
      message: 'Released under the AGPL-3.0 License. · <a href="/docs/privacy.html">Privacy Policy</a>',
      copyright: 'Copyright © 2025-present'
    },

    search: {
      provider: 'local'
    }
  },

  vite: {
    server: {
      allowedHosts: true
    }
  }
})
