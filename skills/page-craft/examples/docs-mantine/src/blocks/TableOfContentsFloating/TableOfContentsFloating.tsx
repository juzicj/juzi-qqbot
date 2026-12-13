import { useState } from 'react';
import { IconListSearch } from '@tabler/icons-react';
import cx from 'clsx';
import { Box, Group, Text } from '@mantine/core';
import { delay } from '../../motion';
import classes from './TableOfContentsFloating.module.css';

const links = [
  { label: '发出去之前，先确认这六项', link: '#check' },
  { label: '发出去的三种方式', link: '#send' },
  { label: '客户说「能不能便宜点」', link: '#reply' },
  { label: '发完之后', link: '#after' },
];

export function TableOfContentsFloating() {
  const [active, setActive] = useState(0);

  const items = links.map((item, index) => (
    <Box<'a'>
      component="a"
      href={item.link}
      onClick={(event) => {
        event.preventDefault();
        setActive(index);
      }}
      key={item.label}
      className={cx(classes.link, 'motion-toc-link', { [classes.linkActive]: active === index })}
      style={delay(index * 60)}
      data-reveal
    >
      {item.label}
    </Box>
  ));

  return (
    <div>
      <Group gap={6} mb={10} data-reveal style={delay(0)}>
        <IconListSearch size={16} stroke={1.6} />
        <Text size="sm" fw={500}>本页目录</Text>
      </Group>
      {items}
    </div>
  );
}
