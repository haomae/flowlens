import React from 'react'
import { ConfigProvider } from 'antd'
import type { ThemeConfig } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { StyleProvider } from '@ant-design/cssinjs'

// 蓝白黑主题：浅蓝主色 + 纯白卡片 + 近黑文字，同时套用 Ant Design 组件体系
export const brandTheme: ThemeConfig = {
  token: {
    colorPrimary: '#4a9bf5',
    colorInfo: '#4a9bf5',
    colorSuccess: '#2e9e6b',
    colorWarning: '#d98324',
    colorError: '#e5484d',
    colorText: '#0f172a',
    colorTextSecondary: '#475569',
    colorTextTertiary: '#94a3b8',
    colorTextQuaternary: '#b6c4d6',
    colorBgBase: '#f4f8fe',
    colorBgContainer: '#ffffff',
    colorBgElevated: '#ffffff',
    colorBgLayout: '#f4f8fe',
    colorBorder: '#c6d9f0',
    colorBorderSecondary: '#dce8f7',
    colorFillAlter: '#f6faff',
    colorFillSecondary: '#eaf2fd',
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    fontFamily: '-apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif',
    fontSize: 13.5,
    controlHeight: 34,
    lineWidth: 1,
    wireframe: false,
  },
  components: {
    Layout: {
      bodyBg: '#f4f8fe',
      siderBg: 'transparent',
      headerBg: 'transparent',
      footerBg: 'transparent',
    },
    Menu: {
      itemBg: 'transparent',
      subMenuItemBg: 'transparent',
      itemColor: '#0f172a',
      itemHoverBg: 'rgba(74, 155, 245, .06)',
      itemHoverColor: '#0f172a',
      itemSelectedBg: '#e8f3ff',
      itemSelectedColor: '#1f6fd0',
      itemHeight: 38,
      itemMarginInline: 0,
      itemBorderRadius: 8,
      activeBarWidth: 2,
      activeBarBorderWidth: 0,
    },
    Card: {
      paddingLG: 18,
      headerFontSize: 15,
      colorBorderSecondary: '#dce8f7',
    },
    Button: {
      controlHeight: 34,
      paddingInline: 14,
      fontWeight: 600,
      primaryShadow: '0 1px 3px rgba(74, 155, 245,.28)',
      defaultBorderColor: '#c6d9f0',
    },
    Switch: { trackHeight: 20, handleSize: 16 },
    Input: { activeShadow: '0 0 0 3px rgba(74, 155, 245,.12)' },
    Select: { optionSelectedBg: '#e8f3ff' },
    Tabs: { itemSelectedColor: '#1f6fd0', inkBarColor: '#4a9bf5', itemHoverColor: '#0f172a' },
    Segmented: { itemSelectedBg: '#ffffff', itemSelectedColor: '#0f172a', trackBg: 'rgba(15, 23, 42,.06)' },
    Modal: { contentBg: '#ffffff', headerBg: '#ffffff' },
    Statistic: { titleFontSize: 12, contentFontSize: 26 },
    Tag: { defaultBg: '#e8f3ff', defaultColor: '#1f6fd0' },
    Progress: { defaultColor: '#4a9bf5', remainingColor: '#eaf2fd' },
  },
}

export function UiProvider({ children, shadowRoot }: { children: React.ReactNode; shadowRoot?: ShadowRoot | null }) {
  const inner = (
    <ConfigProvider locale={zhCN} theme={brandTheme}>
      {children}
    </ConfigProvider>
  )
  if (shadowRoot) {
    return <StyleProvider container={shadowRoot}>{inner}</StyleProvider>
  }
  return inner
}
