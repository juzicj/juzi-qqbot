import { createTheme } from '@mantine/core'

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: 6,
  defaultRadius: 'md',
  radius: { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' },
  fontFamily: '"Noto Sans SC", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  fontFamilyMonospace: '"Roboto Mono", ui-monospace, Menlo, Consolas, monospace',
  headings: {
    fontFamily: '"Noto Serif SC", Georgia, "Songti SC", serif',
    fontWeight: '700',
    sizes: {
      h1: { fontSize: '34px', lineHeight: '1.25' },
      h2: { fontSize: '24px', lineHeight: '1.3' },
      h3: { fontSize: '18px', lineHeight: '1.4' },
    },
  },
  colors: {
    brand: [
      '#fdf0ed', '#f9ddd8', '#f4bab1', '#ef9587', '#eb7866',
      '#e96650', '#e85c44', '#b23a26', '#a03523', '#8e2f1f',
    ],
  },
  other: {
    paper: '#f4f1ea',
    ink: '#191813',
    muted: '#6f675f',
    hairline: '#ddd7ca',
  },
})
