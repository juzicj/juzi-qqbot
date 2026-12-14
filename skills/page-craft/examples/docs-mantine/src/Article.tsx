import { Alert, Blockquote, Badge, Code, Divider, Group, Paper, Stack, Table, Text, Title, Avatar } from '@mantine/core'
import { IconCheck } from '@tabler/icons-react'
import { CountUp } from './motion-ui'
import { delay, staggerIndex } from './motion'

const rows = [
  ['项目写的是客户的目标', '读一遍，客户能说出他要买什么', '「摄影服务」这种品类名'],
  ['金额与交付物一一对应', '每一行都有交付物和天数', '一个总数，下面没有明细'],
  ['有截止日期', '客户知道什么时候交付', '没有日期'],
  ['条款不超过一页', '客户能一分钟读完', '附了四页合同'],
  ['付款方式明确', '客户知道怎么付、什么时候付', '只写「可协商」'],
  ['有一个联系人', '抬头写的是真名', '「尊敬的客户」'],
];

const bullet = (t: string, index: number) => (
  <Group gap={8} align="flex-start" wrap="nowrap" data-reveal style={delay(380 + index * 70)}>
    <IconCheck size={15} stroke={1.8} style={{ marginTop: 4, flex: 'none', color: '#b23a26' }} />
    <Text size="sm" c="dimmed">{t}</Text>
  </Group>
);

export function Article() {
  return (
    <article style={{ paddingBottom: 40 }}>
      <div data-parallax="0.055">
      <Text size="xs" c="brand" tt="uppercase" fw={700} lts="0.14em" mb={8} data-reveal style={delay(0)}>
        使用指南 · 第 3 篇
      </Text>
      <Title order={1} mb={10} data-reveal style={delay(80)}>
        把报价单发给客户
      </Title>
      <Text size="lg" c="dimmed" mb={16} data-reveal style={delay(160)}>
        发出去之前有六项要确认；客户回「能不能便宜点」时，有三种回法。发完之后，系统会替你记住每一步。
      </Text>
      <Group gap="sm" mb={20} data-reveal style={delay(240)}>
        <Avatar color="brand" radius="xl" size="sm">林</Avatar>
        <Text size="sm" c="dimmed">林一 · 独立摄影师</Text>
        <Text size="sm" c="dimmed">·</Text>
        <Text size="sm" c="dimmed">
          <CountUp value={8} suffix=" 分钟阅读" />
        </Text>
        <Badge variant="light" color="gray" radius="xl">更新于 2026-12-13</Badge>
      </Group>
      </div>
      <Divider mb={28} />

      <Title order={2} id="check" mb={10} data-reveal>
        一、发出去之前，先确认这六项
      </Title>
      <Text c="dimmed" mb={16} data-reveal>
        大多数「客户不回」不是价格问题，是报价单本身有让人犹豫的地方。按下面的表过一遍，五分钟能省掉后面几轮来回。
      </Text>

      <Alert
        color="brand"
        variant="light"
        radius="md"
        icon={<IconCheck size={18} />}
        title="先定金额，再定版式"
        mb={18}
        data-reveal
      >
        很多人反过来做：先挑好看的模板，再往里填数字，结果版式挤不下真实项目。轻单的做法是先写清项目与金额，版式会自己适配。
      </Alert>

      <Table
        className="motion-table"
        data-stagger
        withTableBorder
        withColumnBorders
        striped={false}
        fz="sm"
        verticalSpacing="sm"
        mb={18}
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th>检查项</Table.Th>
            <Table.Th>怎么确认</Table.Th>
            <Table.Th>不合格的样子</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row, index) => (
            <Table.Tr key={row[0]} style={staggerIndex(index)}>
              <Table.Td fw={600}>{row[0]}</Table.Td>
              <Table.Td c="dimmed">{row[1]}</Table.Td>
              <Table.Td c="red.7">{row[2]}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>

      <Title order={2} id="send" mb={10} data-reveal>
        二、发出去的三种方式
      </Title>
      <Text c="dimmed" mb={12} data-reveal>
        链接是主渠道，附件是补充，邮件是通知。三者可以同时用，但别只发附件。
      </Text>
      <Stack gap={8} mb={18}>
        {bullet(
          '链接 —— 客户打开就能填金额、点确认，全程不需要注册。发之前先自己用无痕窗口点一遍。',
          0
        )}
        {bullet(
          'PDF —— 只在客户明确要存档时发。轻单里的 PDF 带单号，方便以后对账。',
          1
        )}
        {bullet(
          '微信 / 邮件 —— 一句话说明就行：「链接在上面，金额那栏你直接改，改完点确认就行。」',
          2
        )}
      </Stack>

      <Paper withBorder radius="md" p={0} mb={18} bg="#22201c" data-reveal>
        <Group px="md" py={8} gap={8} style={{ borderBottom: '1px solid #35322c' }}>
          <span style={{ width: 3, height: 13, borderRadius: 2, background: '#d4573f', display: 'block' }} />
          <Text size="xs" c="#9b968c" ff="var(--mantine-font-family-monospace)">分享文案示例</Text>
          <Text size="xs" c="#9b968c" ff="var(--mantine-font-family-monospace)" ml="auto">zh-Hans</Text>
        </Group>
        <Code block style={{ background: 'transparent', color: '#e8e4dc', fontSize: 13, lineHeight: 1.8 }}>
          {'链接: https://qingdan.example/q/QU-2026-0412\n金额: 你直接改，改完点确认\n有效期: 14 天'}
        </Code>
      </Paper>

      <Title order={2} id="reply" mb={10} data-reveal>
        三、客户说「能不能便宜点」
      </Title>
      <Text c="dimmed" mb={12} data-reveal>
        这是最常见的一句。别直接降价，也别解释成本。按情况选一种回法。
      </Text>
      <Title order={3} mb={8} data-reveal>
        情况一：还有余量
      </Title>
      <Text c="dimmed" mb={12} data-reveal>
        直接改金额，在行下面写清楚少了什么。降价要换东西，这是唯一能长期做的做法。
      </Text>
      <Blockquote
        radius="md"
        p="md"
        mb={18}
        style={{ borderLeft: '3px solid #b23a26', background: '#f7e6e1' }}
        data-reveal
      >
        <Text size="lg" style={{ lineHeight: 1.8 }}>
          「跟拍摄从 3 天改成 2 天，费用相应改成 ¥9,600，其余不变。需要我把拍摄范围也同步改一下吗？」
        </Text>
      </Blockquote>
      <Title order={3} mb={8} data-reveal>
        情况二：余量不大
      </Title>
      <Text c="dimmed" mb={12} data-reveal>
        不降价，改交付方式。比如把「精修 60 张」改成「精修 40 张」，总额不动，但客户拿到的东西变具体了。
      </Text>
      <Title order={3} mb={8} data-reveal>
        情况三：确实没有余量
      </Title>
      <Text c="dimmed" mb={12} data-reveal>
        给一个替代方案，而不是一句「不能少」。把选择权交给客户，比拒绝更容易谈下去。
      </Text>

      <Alert
        color="brand"
        variant="light"
        radius="md"
        icon={<IconCheck size={18} />}
        title="客户改过的每一版都留着"
        mb={18}
        data-reveal
      >
        轻单会记录谁在什么时候改了哪一栏。谈崩了不用凭记忆，版本时间线能直接翻给对方看。
      </Alert>

      <Title order={2} id="after" mb={10} data-reveal>
        四、发完之后
      </Title>
      <Text c="dimmed" mb={18} data-reveal>
        客户点「接受报价」，合同按对应条款自动生成，你只需要确认收款方式。逾期 3 天系统会自动提醒双方 —— 这一步不用你手动催。
      </Text>
    </article>
  );
}
