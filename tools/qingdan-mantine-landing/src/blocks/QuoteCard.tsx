import { Badge, Button, Divider, Group, Paper, Table, Text } from '@mantine/core'
import { CountUp } from '../motion-ui'
import { parseMetric, staggerIndex } from '../motion'

const rows = [
  ['跟拍摄 3 天', '¥12,000'],
  ['精修 60 张', '¥2,400'],
  ['场地协调', '¥600'],
  ['交通', '¥380'],
]

const total = '¥15,380'

function Amount({ value }: { value: string }) {
  const metric = parseMetric(value)
  return <CountUp value={metric.num} prefix={metric.prefix} suffix={metric.suffix} />
}

export function QuoteCard() {
  return (
    <Paper withBorder radius="sm" p="md" bg="var(--paper, #faf8f2)" className="motion-lift">
      <Group justify="space-between" mb="xs">
        <Text fw={700} ff="var(--mantine-font-family-headings)">报价单</Text>
        <Text size="xs" c="dimmed" ff="var(--mantine-font-family-monospace)">QU-2026-0412</Text>
      </Group>
      <Divider mb="xs" />
      <Table withRowBorders={false} verticalSpacing={6} fz="sm" className="motion-table" data-stagger>
        <Table.Tbody>
          <Table.Tr style={staggerIndex(0)}>
            <Table.Td c="dimmed" fz="xs">甲方</Table.Td>
            <Table.Td>海盐影像工作室</Table.Td>
          </Table.Tr>
          <Table.Tr style={staggerIndex(1)}>
            <Table.Td c="dimmed" fz="xs">项目</Table.Td>
            <Table.Td>城市旅拍 · 3 天跟拍</Table.Td>
          </Table.Tr>
          {rows.map(([k, v], index) => (
            <Table.Tr key={k} style={staggerIndex(index + 2)}>
              <Table.Td>{k}</Table.Td>
              <Table.Td ta="right" ff="var(--mantine-font-family-monospace)">
                <Amount value={v} />
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Divider my="xs" />
      <Group justify="space-between" align="baseline">
        <Text size="sm" c="dimmed">合计</Text>
        <Text size="xl" fw={700} c="brand.7" ff="var(--mantine-font-family-monospace)">
          <Amount value={total} />
        </Text>
      </Group>
      <Group justify="flex-end" mt="sm" gap="xs">
        <Button variant="default" size="xs" radius="xs">下载 PDF</Button>
        <Button color="dark" size="xs" radius="xs">接受报价</Button>
      </Group>
      <Badge variant="light" size="xs" mt="sm">逾期 3 日自动提醒</Badge>
    </Paper>
  )
}
