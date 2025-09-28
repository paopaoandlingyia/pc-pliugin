import { AbstractTool } from './AbstractTool.js'
import fs from 'fs'
import path from 'path'

export class APTool extends AbstractTool {
  name = 'draw'

  parameters = {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: '用以使用Novelai来生成图片的提示词，可以是中文'
      }
    },
    required: ['prompt']
  }

  description = 'Useful when you want to draw picture'

  async importPlugin(pluginName) {
    try {
      const yunzaiPath = process.cwd()
      const pluginPath = path.join(yunzaiPath, `plugins/nai-plugin/apps/${pluginName}.js`)
      
      if (fs.existsSync(pluginPath)) {
        return await import(`file://${pluginPath}`)
      } else {
        return await import(`/root/TRSS_AllBot/TRSS-Yunzai/plugins/nai-plugin/apps/${pluginName}.js`)
      }
    } catch (pathErr) {
      logger.error(`[NAI工具] 导入${pluginName}路径错误:`, pathErr)
      return await import(`../apps/${pluginName}.js`)
    }
  }

  func = async function (opts, e) {
    let { prompt } = opts
    if (e.at === e.bot.uin) {
      e.at = null
    }
    e.atBot = false
    
    // 判断是否有图片
    const hasImage = e.img && e.img.length > 0
    
    try {
      let Plugin
      let pluginInstance
      let method
      
      if (hasImage) {
        // 使用Image插件进行以图生图
        logger.info(`[NAI工具] 检测到图片，自动使用Image插件进行以图生图`)
        const ImageModule = await this.importPlugin('Image')
        if (!ImageModule || !ImageModule.Image) {
          return 'NAI插件(Image)导入失败，请检查插件是否正确安装'
        }
        Plugin = ImageModule.Image
        pluginInstance = new Plugin(e)
        // 设置消息为#image开头
        e.msg = '#image ' + prompt.trim()
        method = 'image'
      } else {
        // 使用Text插件进行纯文本生图
        logger.info(`[NAI工具] 未检测到图片，使用Text插件进行文本生图`)
        const TextModule = await this.importPlugin('Text')
        if (!TextModule || !TextModule.Text) {
          return 'NAI插件(Text)导入失败，请检查插件是否正确安装'
        }
        Plugin = TextModule.Text
        pluginInstance = new Plugin(e)
        // 设置消息为#draw开头
        e.msg = '#draw ' + prompt.trim()
        method = 'text'
      }
      
      try {
        await pluginInstance[method](e)
        return `图片生成成功，已发送${hasImage ? '（以图生图模式）' : '（纯文本生图模式）'}`
      } catch (pluginErr) {
        // 捕获并记录详细的错误信息
        logger.error(`[NAI工具] 插件执行失败:`, pluginErr)
        if (pluginErr.response) {
          logger.error(`[NAI工具] API响应详情:`, {
            status: pluginErr.response.status,
            statusText: pluginErr.response.statusText,
            data: pluginErr.response.data
          })
        }
        throw pluginErr
      }
    } catch (err) {
      logger.error(`[NAI工具] 调用绘图功能失败:`, err)
      return `绘图失败: ${err.message || '未知错误'}`
    }
  }
}