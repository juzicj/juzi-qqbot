"use client"

import * as React from "react"
import {
  IconCash,
  IconDashboard,
  IconFileDescription,
  IconHelp,
  IconTemplate,
  IconRocket,
  IconSearch,
  IconSettings,
  IconUsers,
  IconMessageCircleQuestion,
} from "@tabler/icons-react"

import { NavDocuments } from "@/components/dashboard/nav-documents"
import { NavMain } from "@/components/dashboard/nav-main"
import { NavSecondary } from "@/components/dashboard/nav-secondary"
import { NavUser } from "@/components/dashboard/nav-user"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

const data = {
  user: {
    name: "林一",
    email: "hi@qingdan.example",
    avatar: "",
  },
  navMain: [
    { title: "概览", url: "#", icon: IconDashboard },
    { title: "报价单", url: "#", icon: IconFileDescription },
    { title: "客户", url: "#", icon: IconUsers },
    { title: "收款", url: "#", icon: IconCash },
    { title: "模板", url: "#", icon: IconTemplate },
  ],
  navSecondary: [
    { title: "设置", url: "#", icon: IconSettings },
    { title: "帮助", url: "#", icon: IconHelp },
    { title: "搜索", url: "#", icon: IconSearch },
  ],
  documents: [
    { name: "快速开始", url: "#", icon: IconRocket },
    { name: "常见问题", url: "#", icon: IconMessageCircleQuestion },
    { name: "服务条款", url: "#", icon: IconFileDescription },
  ],
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              className="data-[slot=sidebar-menu-button]:p-1.5!"
            >
              <a href="#">
                <span className="text-base font-semibold">轻单</span>
                <span className="text-xs tracking-[0.18em] text-muted-foreground uppercase">
                  Qingdan
                </span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={data.navMain} />
        <NavDocuments items={data.documents} />
        <NavSecondary items={data.navSecondary} className="mt-auto" />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={data.user} />
      </SidebarFooter>
    </Sidebar>
  )
}
