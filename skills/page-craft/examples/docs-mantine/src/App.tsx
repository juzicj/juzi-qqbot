import { Anchor, Avatar, Breadcrumbs, Button, Container, Divider, Grid, Group, Paper, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core'
import { IconSearch, IconThumbUp } from '@tabler/icons-react'
import { Article } from './Article'
import { TableOfContents } from './blocks/TableOfContents/TableOfContents'
import { TableOfContentsFloating } from './blocks/TableOfContentsFloating/TableOfContentsFloating'
import { CommentSimple } from './blocks/CommentSimple/CommentSimple'
import { EmailBanner } from './blocks/EmailBanner/EmailBanner'
import { CountUp, MotionChrome } from './motion-ui'
import { delay, useParallaxScope, useRevealScope, useScrolledPast } from './motion'

const related = [
  ['下一步', '客户改价之后', '三种回法与版本记录'],
  ['相关', '收款与对账', '微信、支付宝、对公三种方式'],
  ['模板', '按行业选版式', '摄影、设计、婚礼三类'],
];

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
        <Container size="xl" py={10}>
          <Group justify="space-between" gap="md">
            <Group gap="md">
              <Text fw={700} ff="var(--mantine-font-family-headings)" size="lg" lh={1}>轻单</Text>
              <Breadcrumbs separator="/">
                <Text size="sm" c="dimmed">使用指南</Text>
                <Text size="sm" fw={500}>把报价单发给客户</Text>
              </Breadcrumbs>
            </Group>
            <Group gap="sm">
              <TextInput
                className="motion-field"
                placeholder="搜文档"
                leftSection={<IconSearch size={14} />}
                radius="xl"
                w={220}
                styles={{ input: { background: '#fdfcf9', borderColor: '#ddd7ca' } }}
              />
              <Button variant="default" radius="xl" size="sm">复制链接</Button>
            </Group>
          </Group>
        </Container>
      </header>

      <Container size="xl">
        <Grid gutter={40} mt={20}>
          <Grid.Col span={{ base: 12, md: 3 }}>
            <div style={{ position: 'sticky', top: 78 }}><TableOfContents /></div>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 6 }}>
            <div data-parallax="0.028">
              <Article />
            </div>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 3 }}>
            <div style={{ position: 'sticky', top: 78 }}>
              <TableOfContentsFloating />
              <Paper withBorder radius="md" p="md" mt="md" bg="#fdfcf9" className="motion-lift" data-reveal data-parallax="0.05" style={delay(120)}>
                <Text size="sm" fw={600} mb={10}>这篇有用吗？</Text>
                <Group gap={8}>
                  <Button
                    variant="default"
                    radius="xl"
                    size="xs"
                    leftSection={<IconThumbUp size={13} />}
                  >
                    有用 · <CountUp value={12} />
                  </Button>
                  <Button variant="default" radius="xl" size="xs">没用</Button>
                </Group>
              </Paper>
              <Paper withBorder radius="md" p="md" mt="md" bg="#fdfcf9" className="motion-lift" data-reveal style={delay(200)}>
                <Group justify="space-between" gap="xs">
                  <Anchor size="sm" c="dimmed">← 填金额与项目</Anchor>
                  <Anchor size="sm" c="dimmed">客户改价之后 →</Anchor>
                </Group>
              </Paper>
            </div>
          </Grid.Col>
        </Grid>

        <div style={{ maxWidth: 720, margin: '0 auto', paddingBottom: 48 }}>
          <Title order={2} mb={16} data-reveal>相关文档</Title>
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md" mb={40} data-parallax="0.028">
            {related.map((c, index) => (
              <Paper
                key={c[1]}
                withBorder
                radius="md"
                p="md"
                bg="#fdfcf9"
                className="motion-lift"
                data-reveal
                style={delay(index * 90)}
              >
                <Text size="xs" c="brand" tt="uppercase" fw={700} lts="0.12em" mb={6}>{c[0]}</Text>
                <Text fw={600} mb={4}>{c[1]}</Text>
                <Text size="sm" c="dimmed">{c[2]}</Text>
              </Paper>
            ))}
          </SimpleGrid>

          <Divider mb={28} />
          <Title order={2} mb={16} data-reveal>
            留言 <Text span c="dimmed" size="sm" fw={400}>· 2 条</Text>
          </Title>
          <Stack gap="lg" mb={36}>
            <div data-reveal style={delay(0)}>
              <CommentSimple />
            </div>
            <Paper withBorder radius="md" p="md" bg="#fdfcf9" className="motion-lift" data-reveal style={delay(90)}>
              <Group gap="sm">
                <Avatar color="brand" radius="xl">阿</Avatar>
                <div>
                  <Text size="sm">阿柯</Text>
                  <Text size="xs" c="dimmed">5 天前</Text>
                </div>
              </Group>
              <Text pl={54} pt="sm" size="sm">想问婚礼单要不要单独列「跟妆」和「摄影」两行？分开列客户好比较。</Text>
            </Paper>
          </Stack>

          <EmailBanner />
        </div>
      </Container>

      <footer style={{ borderTop: '1px solid #ddd7ca', marginTop: 40, padding: '22px 0 44px' }} data-reveal>
        <Container size="xl">
          <Group justify="space-between" gap="md">
            <Text fw={700} ff="var(--mantine-font-family-headings)">轻单</Text>
            <Group gap="lg">
              <Anchor c="dimmed" fz="sm">使用指南</Anchor>
              <Anchor c="dimmed" fz="sm">模板</Anchor>
              <Anchor c="dimmed" fz="sm">状态</Anchor>
              <Anchor c="dimmed" fz="sm">隐私政策</Anchor>
            </Group>
            <Text size="sm" c="dimmed">杭州 · hello@qingdan.example</Text>
          </Group>
        </Container>
      </footer>

      <MotionChrome />
    </div>
  );
}
