import { Container, Overlay, SimpleGrid, Text, Title, UnstyledButton } from '@mantine/core';
import { ContactIconsList } from './ContactIcons';
import { delay } from '../../motion';
import classes from './FaqWithHeader.module.css';

const categories = [
  { label: '轻单和 Word 模板有什么区别？', hint: '一个链接，客人自己填' },
  { label: '可以先免费用着吗？', hint: '每月 3 份，长期有效' },
  { label: '客户需要注册账号吗？', hint: '全程无账号' },
];

export function FaqWithHeader() {
  const items = categories.map((category, index) => (
    <UnstyledButton
      className={classes.categoryCard + ' motion-lift'}
      key={category.label}
      data-reveal
      style={delay(index * 90)}
    >
      <Overlay color="#000" opacity={0.35} zIndex={1} />
      <div style={{ position: 'relative', zIndex: 2 }}>
        <Text size="lg" ta="center" fw={700} className={classes.categoryLabel}>
          {category.label}
        </Text>
        <Text size="sm" ta="center" c="rgba(255,255,255,.75)" mt={6}>
          {category.hint}
        </Text>
      </div>
    </UnstyledButton>
  ));

  return (
    <Container className={classes.wrapper} size="lg">
      <div className={classes.header} data-reveal>
        <div>
          <Title className={classes.title}>常见问题</Title>
          <Title className={classes.titleOverlay} role="presentation">
            FAQ
          </Title>
        </div>

        <div className={classes.contact + ' motion-lift'}>
          <Text size="xl" fw={500} className={classes.contactTitle}>
            联系我们
          </Text>

          <ContactIconsList />
        </div>
      </div>

      <SimpleGrid cols={{ base: 1, sm: 3 }}>{items}</SimpleGrid>
    </Container>
  );
}
