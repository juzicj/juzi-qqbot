import { IconFileDescription, IconReceipt, IconWallet } from '@tabler/icons-react';
import { Button, Grid, SimpleGrid, Text, ThemeIcon, Title } from '@mantine/core';
import { delay } from '../../motion';
import classes from './FeaturesTitle.module.css';

const features = [
  {
    icon: IconReceipt,
    title: '01 报价单',
    description: '客户自己填金额和日期，你定的版式一个字不会乱。改一次价格，全套模板跟着变。',
  },
  {
    icon: IconFileDescription,
    title: '02 合同',
    description: '报价确认就生成对应条款，签署记录和版本留在同一条时间线上，客户改了什么你看得见。',
  },
  {
    icon: IconWallet,
    title: '03 收款',
    description: '微信、支付宝、对公转账三种方式，客户点「已付」自动核销，超期自动提醒，账目自己长出来。',
  },
];

export function FeaturesTitle() {
  const items = features.map((feature, index) => (
    <div key={feature.title} className="motion-lift" data-reveal style={delay(index * 90)}>
      <ThemeIcon
        size={44}
        radius="md"
        variant="gradient"
        gradient={{ deg: 133, from: 'brand', to: 'brand.4' }}
        className="motion-icon"
      >
        <feature.icon size={26} stroke={1.5} />
      </ThemeIcon>
      <Text fz="lg" mt="sm" fw={500}>
        {feature.title}
      </Text>
      <Text c="dimmed" fz="sm">
        {feature.description}
      </Text>
    </div>
  ));

  return (
    <div className={classes.wrapper}>
      <Grid gap={80}>
        <Grid.Col span={{ base: 12, md: 5 }} data-reveal>
          <Title className={classes.title} order={2}>
            它替你干的，是这三件事
          </Title>
          <Text c="dimmed">
            不是一个大而全的工作台。报价、合同、收款，各自独立，谁也不挡着谁。
          </Text>

          <Button
            variant="gradient"
            gradient={{ deg: 133, from: 'brand', to: 'brand.4' }}
            size="lg"
            radius="md"
            mt="xl"
          >
            免费做第一份报价单
          </Button>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing={30}>
            {items}
          </SimpleGrid>
        </Grid.Col>
      </Grid>
    </div>
  );
}
