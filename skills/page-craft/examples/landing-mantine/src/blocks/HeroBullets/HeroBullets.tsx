import { IconCheck } from '@tabler/icons-react';
import { Button, Container, Group, List, Text, ThemeIcon, Title } from '@mantine/core';
import { QuoteCard } from '../QuoteCard';
import { delay } from '../../motion';
import classes from './HeroBullets.module.css';

export function HeroBullets() {
  return (
    <Container size="md">
      <div className={classes.inner}>
        <div className={classes.content}>
          <Title className={classes.title} data-reveal style={delay(60)}>
            报价、<span className={classes.highlight}>合同</span>、收款，<br />一个链接发出去。
          </Title>
          <Text c="dimmed" mt="md" data-reveal style={delay(130)}>
            给摄影师、设计师、翻译和手艺人。三份文书合成一个能点开的单页，客人填金额、按确认、付款，剩下的归你。
          </Text>

          <List
            mt={30}
            spacing="sm"
            size="sm"
            icon={
              <ThemeIcon size={20} radius="xl">
                <IconCheck size={12} stroke={1.5} />
              </ThemeIcon>
            }
          >
            <List.Item data-reveal style={delay(200)}>
              <b>无需注册</b> – 客人打开链接就能看、填金额、确认
            </List.Item>
            <List.Item data-reveal style={delay(270)}>
              <b>导出 PDF 与 CSV</b> – 数据随时带走，专业版还支持整站导出 JSON
            </List.Item>
            <List.Item data-reveal style={delay(340)}>
              <b>逾期自动提醒</b> – 不必再手动催款，账目自己长出来
            </List.Item>
          </List>

          <Group mt={30} data-reveal style={delay(410)}>
            <Button radius="xl" size="md" className={classes.control} color="brand">
              免费做第一份报价单
            </Button>
            <Button variant="default" radius="xl" size="md" className={classes.control}>
              看一份真实报价单
            </Button>
          </Group>
        </div>
        <div className={classes.image} data-reveal style={delay(180)}>
          <QuoteCard />
        </div>
      </div>
    </Container>
  );
}
