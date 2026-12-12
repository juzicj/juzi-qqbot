import { Button, Image, Text, TextInput, Title } from '@mantine/core';
import image from './image.svg';
import classes from './EmailBanner.module.css';

export function EmailBanner() {
  return (
    <div className={classes.wrapper + ' motion-lift'} data-reveal>
      <div className={classes.body}>
        <Title className={classes.title}>每月一封，只讲有用的</Title>
        <Text fw={500} fz="lg" mb={5}>
          新功能、价格变动、还有别的摄影师踩过的坑。
        </Text>
        <Text fz="sm" c="dimmed">
          每月最后一个周日发一封，随时可以退订，不发广告。
        </Text>
        <div className={classes.controls}>
          <TextInput
            placeholder="你的邮箱"
            className="motion-field"
            classNames={{ input: classes.input, root: classes.inputWrapper }}
            radius="md"
            size="md"
          />
          <Button className={classes.control} radius="md" size="md" color="brand">
            订阅
          </Button>
        </div>
      </div>
      <Image src={image.src} className={classes.image + ' motion-icon'} alt="" />
    </div>
  );
}
