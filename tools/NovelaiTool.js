import { AbstractTool } from './AbstractTool.js'
import fs from 'fs'

export class APTool extends AbstractTool {
  name = 'draw'

  parameters = {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'Prompt words for calling NovelAI to generate images, pay attention to using English and conforming to NovelAI format'
      }
    },
    required: ['prompt']
  }

  description = '需要画图时可参考以下步骤和原则绘制高质量图片： 1. 遵循绘画公式： `画师串 + 描述词 + 质量词条`。2. 明确角色： 角色名称使用词条形式，例如 `keqing(genshin impact)`。4. 选择画风（画师串）： 画风同样以画师词条组合的形式呈现。可以使用已有的画师串，或者自行调整。 例如：`{artist:ciloranko}, [artist:tianliang duohe fangdongye], [artist:sho_(sho_lwlw)], [artist:baku-p], [artist:tsubasa_tsubasa]` 5. 添加画面描述词，例如画面背景，人物动作。6. 使用加权和降权：`{}`：增加 tag 在施法串中的权重，可多次使用。 `[]`：减少 tag 在施法串中的权重，可多次使用。 例如：`{{starry sky}}`, `[night]` 7. 添加质量词条： 使用质量词条以指定生成图片的精细程度。示例词条：`best quality, amazing quality, very aesthetic, absurdres, realistic, reverse light, golden light, warm-toned`'

  // 直接使用固定绝对路径导入插件
  async importPlugin(pluginName) {
    const absPath = `/root/TRSS_AllBot/TRSS-Yunzai/plugins/nai-plugin/apps/${pluginName}.js`
    
    // 检查文件是否存在
    if (!fs.existsSync(absPath)) {
      throw new Error(`插件文件不存在: ${absPath}`)
    }
    
    // 使用 file:// 协议导入
    return await import(`file://${absPath}`)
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
