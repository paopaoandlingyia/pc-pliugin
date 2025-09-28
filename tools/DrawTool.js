import { AbstractTool } from './AbstractTool.js'

export class DrawTool extends AbstractTool {
  name = 'draw'
  description = 'Generate an image using SiliconFlow API. The prompt should be in English with keywords separated by commas.'

  parameters = {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'Drawing prompt for image generation. Should be in English with keywords separated by commas.'
      }
    },
    required: ['prompt']
  }

  func = async function (opts, e) {
    const { prompt } = opts
    
    if (e.at === e.bot.uin) {
      e.at = null
    }
    e.atBot = false

    try {
      // 导入FLUXDEV类
      const { FLUXDEV } = await import('../../example/flux.js')
      const drawer = new FLUXDEV()
      
      // 标记这个请求来自DrawTool
      e.isFromDrawTool = true
      
      // 设置消息内容并调用draw方法
      e.msg = '#flux ' + prompt
      const result = await drawer.draw(e)
      
      // 发送图片
      if (result && result.type === 'image' && result.base64) {
        let msg = [
          segment.image(`base64://${result.base64}`),
          `\n图片生成完成！\n提示词：${result.prompt}`
        ]
        if (result.inference_time) {
          msg.push(`\n推理时间：${result.inference_time.toFixed(2)}秒`)
        }
        await e.reply(msg)
      }
      
      return 'draw success, picture has been sent.'
    } catch (err) {
      console.error('Drawing error:', err)
      if (err.message.includes('Cannot find module')) {
        throw new Error('FLUXDEV plugin is not installed or path is incorrect.')
      }
      throw new Error(`Image generation failed: ${err.message}`)
    }
  }
}
