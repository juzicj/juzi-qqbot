import { Anchor, Button, Container, Group, Table, Text, Title } from '@mantine/core'
import { HeroBullets } from './blocks/HeroBullets/HeroBullets'
import { FeaturesTitle } from './blocks/FeaturesTitle/FeaturesTitle'
import { StatsGrid } from './blocks/StatsGrid/StatsGrid'
import { FaqWithHeader } from './blocks/FaqWithHeader/FaqWithHeader'
import { FooterSimple } from './blocks/FooterSimple/FooterSimple'
import { CountUp, MotionChrome } from './motion-ui'
import { delay, parseMetric, staggerIndex, useParallaxScope, useRevealScope, useScrolledPast } from './motion'

const plans = [
  { name: '免费', who: '一个人的起步', items: '每月 3 份报价单、1 套模板、PDF 导出', price: '¥0' },
  { name: '专业', who: '稳定接单的单人', items: '无限报价与合同、电子签、逾期提醒、模板库', price: '¥39' },
  { name: '工作室', who: '两到三人的小团队', items: '3 个成员、品牌样式、账目看板、优先支持', price: '¥99' },
]

function Price({ value }: { value: string }) {
  const metric = parseMetric(value)
  if (metric.num <= 0) {
    return <>{value}</>
  }
  return <CountUp value={metric.num} prefix={metric.prefix} />
}

function Pricing() {
  return (
    <Container size="lg" py={60} data-reveal>
      <Title order={2} ta="center" mb={8}>
        价格
      </Title>
      <Text c="dimmed" ta="center" mb={40}>
        先用免费版做完一份报价单，再决定要不要继续。
      </Text>
      <Table
        className="motion-table"
        data-stagger
        withTableBorder
        withColumnBorders
        striped={false}
        fz="sm"
        verticalSpacing="md"
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={280}>档位</Table.Th>
            <Table.Th>包含</Table.Th>
            <Table.Th ta="right">价格</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {plans.map((p, index) => (
            <Table.Tr key={p.name} style={staggerIndex(index)}>
              <Table.Td>
                <Text fw={700} ff="var(--mantine-font-family-headings)">{p.name}</Text>
                <Text size="xs" c="dimmed">{p.who}</Text>
              </Table.Td>
              <Table.Td c="dimmed">{p.items}</Table.Td>
              <Table.Td ta="right">
                <Text fw={700} ff="var(--mantine-font-family-monospace)">
                  <Price value={p.price} />
                </Text>
                <Text size="xs" c="dimmed">每月</Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Container>
  )
}

export default function App() {
  useRevealScope()
  useParallaxScope()
  const scrolled = useScrolledPast(80)

  return (
    <div style={{ background: '#f4f1ea', minHeight: '100vh', color: '#191813' }}>
      <header
        className={'motion-header' + (scrolled ? ' is-scrolled' : '')}
        style={{ position: 'sticky', top: 0, zIndex: 30 }}
      >
        <Container size="lg" py="md">
          <Group justify="space-between">
            <div data-reveal style={delay(0)}>
              <Text fw={700} ff="var(--mantine-font-family-headings)" size="lg" lh={1.1}>
                轻单
              </Text>
              <Text size="xs" c="dimmed" style={{ letterSpacing: '.18em', textTransform: 'uppercase' }}>
                Qingdan
              </Text>
            </div>
            <Group gap="lg" visibleFrom="sm">
              <Anchor size="sm" c="dimmed" data-reveal style={delay(90)}>怎么用</Anchor>
              <Anchor size="sm" c="dimmed" data-reveal style={delay(170)}>价格</Anchor>
              <Anchor size="sm" c="dimmed" data-reveal style={delay(250)}>问题</Anchor>
              <Button size="xs" radius="xl" color="brand" data-reveal style={delay(330)}>
                免费开始
              </Button>
            </Group>
          </Group>
        </Container>
      </header>

      <div data-parallax="0.05">
        <HeroBullets />
      </div>
      <div data-parallax="0.035">
        <StatsGrid />
      </div>
      <div data-parallax="0.025">
        <FeaturesTitle />
      </div>
      <div data-parallax="0.03">
        <Pricing />
      </div>
      <div data-parallax="0.035">
        <FaqWithHeader />
      </div>
      <FooterSimple />

      <MotionChrome />
    </div>
  )
}
