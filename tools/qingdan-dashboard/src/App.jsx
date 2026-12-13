import { ThemeProvider } from "next-themes"

import { ChartAreaInteractive } from "@/components/dashboard/chart-area-interactive"
import { DataTable } from "@/components/dashboard/data-table"
import { SectionCards } from "@/components/dashboard/section-cards"
import { SiteHeader } from "@/components/dashboard/site-header"
import { AppSidebar } from "@/components/dashboard/app-sidebar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"

import { MotionChrome } from "./motion-ui"
import { useParallaxScope, useRevealScope } from "./motion"

import data from "@/components/dashboard/data.json"

export default function App() {
  useRevealScope()
  useParallaxScope()

  return (
    <ThemeProvider attribute="class" forcedTheme="light" disableTransitionOnChange>
      <SidebarProvider
        style={{
          "--sidebar-width": "calc(var(--spacing) * 64)",
          "--header-height": "calc(var(--spacing) * 12)",
        }}
      >
        <AppSidebar variant="inset" />
        <SidebarInset>
          <SiteHeader />
          <div className="flex flex-1 flex-col">
            <div className="@container/main flex flex-1 flex-col gap-2" data-parallax="0.008">
              <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
                <div data-parallax="0.045">
                  <SectionCards />
                </div>
                <div className="px-4 lg:px-6" data-parallax="0.06">
                  <ChartAreaInteractive />
                </div>
                <div data-parallax="0.03">
                  <DataTable data={data} />
                </div>
              </div>
            </div>
          </div>
        </SidebarInset>
        <MotionChrome />
        <Toaster />
      </SidebarProvider>
    </ThemeProvider>
  )
}
