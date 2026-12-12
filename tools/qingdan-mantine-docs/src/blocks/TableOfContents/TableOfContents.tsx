import { IconListSearch } from '@tabler/icons-react';
import cx from 'clsx';
import { Box, Group, Text } from '@mantine/core';
import { delay } from '../../motion';
import classes from './TableOfContents.module.css';

const links = [
  { label: '开始', link: '#start', order: 0 },
  { label: '建第一份报价单', link: '#start', order: 1 },
  { label: '选一个版式', link: '#start', order: 1 },
  { label: '填金额与项目', link: '#start', order: 1 },
  { label: '发送与跟进', link: '#send', order: 0 },
  { label: '把报价单发给客户', link: '#send', order: 1 },
  { label: '客户改价之后', link: '#reply', order: 1 },
  { label: '收款与对账', link: '#reply', order: 1 },
  { label: '进阶', link: '#after', order: 0 },
  { label: '多档位与套餐', link: '#after', order: 1 },
  { label: '团队协作', link: '#after', order: 1 },
];

const active = '#send';

export function TableOfContents() {
  const items = links.map((item, index) => (
    <Box<'a'>
      component="a"
      href={item.link}
      onClick={(event) => event.preventDefault()}
      key={item.label}
      className={cx(classes.link, 'motion-toc-link', { [classes.linkActive]: active === item.link })}
      style={{ ...delay(index * 45), paddingLeft: item.order === 0 ? 0 : 16 }}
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
