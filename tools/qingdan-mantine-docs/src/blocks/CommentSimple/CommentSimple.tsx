import { Avatar, Group, Text } from '@mantine/core';

export function CommentSimple() {
  return (
    <div>
      <Group>
        <Avatar color="brand" radius="xl">周</Avatar>
        <div>
          <Text size="sm">周野</Text>
          <Text size="xs" c="dimmed">2 天前</Text>
        </div>
      </Group>
      <Text pl={54} pt="sm" size="sm">
        「客户说能不能便宜点」那一段抄了。客户真的顺着往下选了 18,000 那档，反而多赚了一千。
        以前遇到这种话只会回一句「成本价」。
      </Text>
    </div>
  );
}
