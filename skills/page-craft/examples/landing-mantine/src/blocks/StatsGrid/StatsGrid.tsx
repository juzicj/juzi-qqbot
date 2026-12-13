import { IconArrowDownRight, IconArrowUpRight, IconCoin, IconReceipt2, IconUserPlus, IconDiscount2 } from '@tabler/icons-react';
import { Group, Paper, SimpleGrid, Text } from '@mantine/core';
import { CountUp } from '../../motion-ui';
import { delay, parseMetric } from '../../motion';
import classes from './StatsGrid.module.css';

const icons = {
  user: IconUserPlus,
  discount: IconDiscount2,
  receipt: IconReceipt2,
  coin: IconCoin,
};

const data = [
  { title: '本月已收款', icon: 'receipt', value: '¥86,400', diff: 18 },
  { title: '待收款', icon: 'coin', value: '¥32,100', diff: -6 },
  { title: '待确认报价单', icon: 'discount', value: '7', diff: 0 },
  { title: '平均回款天数', icon: 'user', value: '5 天', diff: 16 },
] as const;

export function StatsGrid() {
  const stats = data.map((stat, index) => {
    const Icon = icons[stat.icon];
    const DiffIcon = stat.diff >= 0 ? IconArrowUpRight : IconArrowDownRight;
    const metric = parseMetric(stat.value);

    return (
      <Paper
        withBorder
        p="md"
        radius="md"
        key={stat.title}
        className="motion-lift"
        data-reveal
        style={delay(index * 90)}
      >
        <Group justify="space-between">
          <Text size="xs" c="dimmed" className={classes.title}>
            {stat.title}
          </Text>
          <Icon className={classes.icon + ' motion-icon'} size={22} stroke={1.5} />
        </Group>

        <Group align="flex-end" gap="xs" mt={25}>
          <Text className={classes.value}>
            <CountUp value={metric.num} prefix={metric.prefix} suffix={metric.suffix} />
          </Text>
          <Text c={stat.diff >= 0 ? 'teal' : 'red'} fz="sm" fw={500} className={classes.diff}>
            <span>{stat.diff === 0 ? '平均 4 份等你确认' : stat.diff + '%'}</span>
            {stat.diff !== 0 && (
              <DiffIcon
                size={16}
                stroke={1.5}
                className="motion-icon"
              />
            )}
          </Text>
        </Group>

        <Text fz="xs" c="dimmed" mt={7}>
          较上月同期
        </Text>
      </Paper>
    );
  });
  return (
    <div className={classes.root}>
      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }}>{stats}</SimpleGrid>
    </div>
  );
}
