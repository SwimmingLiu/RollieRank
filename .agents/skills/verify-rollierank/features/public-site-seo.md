# 公开官网 SEO/GEO

入口：官网静态首页及三篇专题页。不要把爬取许可当成收录、推荐或实际引用。首页公开说明微信小程序名称，三条指南链接无需展开。四页原生详情使用键盘 Enter 展开和收起，不应有横向溢出；分值标为套卷示例。

- 单测：`node --test test/site-seo-geo.test.js test/wechat-search-seo.test.js`。
- 浏览器验证：`python scripts/verify-public-site-seo.py`。仅在回环地址提供真实 site 文件，阻止外部请求，检查 320/390/430/1280 四种宽度，自带截图证据。完整门禁 `npm run verify -- all` 会运行该检查。
- 验证线上时只读取公开网页；不在门禁提交正式答卷、推送搜一搜或发布内容。
