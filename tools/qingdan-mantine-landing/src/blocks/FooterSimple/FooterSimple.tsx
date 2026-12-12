import { Anchor, Container, Group, Text } from '@mantine/core';
import classes from './FooterSimple.module.css';

const links = [
  { link: '#', label: '隐私政策' },
  { link: '#', label: '服务条款' },
  { link: '#', label: '快速开始' },
  { link: '#', label: '常见问题' },
];

export function FooterSimple() {
  const items = links.map((link) => (
    <Anchor<'a'>
      c="dimmed"
      key={link.label}
      href={link.link}
      onClick={(event) => event.preventDefault()}
      size="sm"
    >
      {link.label}
    </Anchor>
  ));

  return (
    <div className={classes.footer} data-reveal>
      <Container className={classes.inner}>
        <div>
          <Text fw={700} ff="var(--mantine-font-family-headings)">轻单</Text>
          <Text size="xs" c="dimmed">杭州 · hello@qingdan.example</Text>
        </div>
        <Group className={classes.links}>{items}</Group>
      </Container>
    </div>
  );
}
