#!/usr/bin/env python3
"""Build normalized gzipped schema-v1 provincial position catalogs + bundled-index.json
from verified official .gov.cn / official portal Excel & ZIP position tables.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import zipfile
from bisect import bisect_right
from pathlib import Path
from urllib.parse import quote

import openpyxl
import xlrd

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "positions"
RETRIEVED_AT = "2026-11-28"

# Ordered list of all 30 verified official provincial sources (2027 cycle first, then 2026 cycle).
PROVINCIAL_SOURCES = [
    # ---- 2027 cycle (8 provinces/municipalities already published Oct-Nov 2026) ----
    {
        "id": "shengkao-beijing-2027",
        "region": "北京",
        "year": 2027,
        "label": "北京市各级机关2027年度考试录用公务员职位计划表",
        "publisher": "中共北京市委组织部（北京组工网）",
        "announcementPage": "https://www.bjdj.gov.cn/article/3000213524.html",
        "sourcePage": "https://www.bjdj.gov.cn/article/3000213524.html",
        "downloadUrl": "https://ks3-cn-beijing.ksyun.com/zgw/article/3000213524/content/20261109100727_658.xls",
        "files": ["beijing-2027.xls"],
    },
    {
        "id": "shengkao-tianjin-2027",
        "region": "天津",
        "year": 2027,
        "label": "天津市2027年度考试录用公务员职位表",
        "publisher": "天津市公务员局（天津政务网）",
        "announcementPage": "https://www.tj.gov.cn/zwgk/zfxxgkzl/fdzdgknr/zkly/zk/202611/t20261103_7649185.html",
        "sourcePage": "https://www.tj.gov.cn/zwgk/zfxxgkzl/fdzdgknr/zkly/zk/202611/t20261103_7649185.html",
        "downloadUrl": "https://www.tj.gov.cn/zwgk/zfxxgkzl/fdzdgknr/zkly/zk/202611/W020261103587711362896.xlsx",
        "files": ["tianjin-2027.xlsx"],
    },
    {
        "id": "shengkao-shanghai-2027",
        "region": "上海",
        "year": 2027,
        "label": "上海市2027年度考试录用公务员招考简章",
        "publisher": "上海市公务员局",
        "announcementPage": "https://shacs.gov.cn/recruits/440/article/1465",
        "sourcePage": "https://shacs.gov.cn/recruits/440",
        "downloadUrl": "https://shacs.gov.cn/gwyj/api/files/fetch?fid=93e10a70-fb5a-4315-af04-623866145d89",
        "files": ["shanghai-2027.xls"],
    },
    {
        "id": "shengkao-jiangsu-2027",
        "region": "江苏",
        "year": 2027,
        "label": "江苏省2027年度考试录用公务员职位简介表",
        "publisher": "中共江苏省委组织部（江苏先锋网）",
        "announcementPage": "https://www.jszzb.gov.cn/2027ndkslygwyzt/zkgg/art/2026/art_d8bec4f4afcf4cbaa5842b8b611e504f.html",
        "sourcePage": "https://www.jszzb.gov.cn/2027ndkslygwyzt/zkgg/art/2026/art_d8bec4f4afcf4cbaa5842b8b611e504f.html",
        "downloadUrl": "https://www.jszzb.gov.cn/cms_files/filemanager/1349744651/attach/202610/c833fa28fc594a1fa613b5620496781f.zip",
        "files": ["jiangsu-2027-prov.xls", "jiangsu-2027-vertical.zip", "jiangsu-2027-cities.zip"],
        "combineAreaDeptCode": True,
    },
    {
        "id": "shengkao-zhejiang-2027",
        "region": "浙江",
        "year": 2027,
        "label": "浙江省各级机关单位2027年度考试录用公务员招考职位一览表",
        "publisher": "浙江省公务员局（浙江省公务员考试录用网）",
        "announcementPage": "http://gwy.zjks.gov.cn/zjgwy/website/init.htm",
        "sourcePage": "http://gwy.zjks.gov.cn/zjgwy/website/init.htm",
        "downloadUrl": "http://omwb.oss-cn-beijing.aliyuncs.com/zjgwy2026/ae5a6c06b425b1a80dc26b52ae64c568",
        "files": ["zhejiang-2027.xlsx"],
    },
    {
        "id": "shengkao-guangdong-2027",
        "region": "广东",
        "year": 2027,
        "label": "广东省2027年考试录用公务员职位表",
        "publisher": "中共广东省委组织部 / 广东省人事考试局",
        "announcementPage": "https://rsks.gd.gov.cn/wsbs/gwyks/2026/2027gdsk/content/post_4973446.html",
        "sourcePage": "https://rsks.gd.gov.cn/wsbs/gwyks/2026/2027gdsk/",
        "downloadUrl": "https://rsks.gd.gov.cn/attachment/0/628/628801/4973446.zip",
        "files": ["guangdong-2027.zip"],
        "zipFilter": "职位表",
    },
    {
        "id": "shengkao-shandong-2027",
        "region": "山东",
        "year": 2027,
        "label": "山东省2027年度考试录用公务员职位表",
        "publisher": "中共山东省委组织部（灯塔-党建在线）及各地市公务员主管部门",
        "announcementPage": "https://www.dtdjzx.gov.cn/web/dtdjzx/lygwyzkgg/131234.html",
        "sourcePage": "https://gwy.sdrsks.org.cn/skbm2027.html",
        "downloadUrl": "https://dyjyzyk.dtdjzx.gov.cn/zyk-shengnei/uploads/ueditor/file/2026-11-04/3852065468852481734.xlsx",
        "files": ["shandong-2027-prov.xlsx", "shandong-2027-cities.zip"],
    },
    {
        "id": "shengkao-sichuan-2027",
        "region": "四川",
        "year": 2027,
        "label": "四川省2027年度公开考试录用公务员职位情况表",
        "publisher": "中共四川省委组织部 / 四川省人事考试专栏",
        "announcementPage": "https://www.scpta.com.cn/front/News/info/3b4494f2ae4c4cf1a7c793ddde3a4c9f?t=56",
        "sourcePage": "https://www.scpta.com.cn/front/News/List/56",
        "downloadUrl": "https://www.scpta.com.cn/front/download-1c508f3105014993a0cb61cfdb68201b",
        "files": ["sichuan-2027.zip"],
        "dedupe": True,
    },
    # ---- 2026 cycle (22 provinces/municipalities/autonomous regions) ----
    {
        "id": "shengkao-hebei-2026",
        "region": "河北",
        "year": 2026,
        "label": "河北省2026年度公务员录用省市县乡四级联考职位表",
        "publisher": "河北省公务员局（河北省人事考试网）",
        "announcementPage": "https://www.hebpta.com.cn/article?id=13104",
        "sourcePage": "https://www.hebpta.com.cn/article?id=13104",
        "downloadUrl": "https://www.hebpta.com.cn:8090/upload/20260130/7b2732e7-502e-4d39-bddc-ea0f749d34af.xlsx",
        "files": ["hebei-2026.xlsx"],
    },
    {
        "id": "shengkao-shanxi-2026",
        "region": "山西",
        "year": 2026,
        "label": "山西省2026年度考试录用公务员职位表",
        "publisher": "山西省公务员局（山西省人社厅人事考试专栏）",
        "announcementPage": "https://rst.shanxi.gov.cn/rsks/gwyks/2026gwyks/202601/t20260119_10042625.shtml",
        "sourcePage": "https://rst.shanxi.gov.cn/rsks/gwyks/2026gwyks/202601/t20260119_10042625.shtml",
        "downloadUrl": "https://rst.shanxi.gov.cn/rsks/gwyks/2026gwyks/202601/P020260119611362331143.xls",
        "files": ["shanxi-2026.xls"],
        "synthCode": True,
    },
    {
        "id": "shengkao-neimenggu-2026",
        "region": "内蒙古",
        "year": 2026,
        "label": "内蒙古自治区2026年考试录用公务员和工作人员职位表",
        "publisher": "内蒙古自治区党委组织部 / 内蒙古人事考试网",
        "announcementPage": "http://www.impta.com.cn/dangzhengqungwy/2026122104117.asp",
        "sourcePage": "http://www.impta.com.cn/dangzhengqungwy/2026122104117.asp",
        "downloadUrl": "http://www.impta.com.cn/dangzhengqungwy/2026122104117.asp",
        "files": ["neimenggu-2026.xlsx"],
        "synthCode": True,
    },
    {
        "id": "shengkao-liaoning-2026",
        "region": "辽宁",
        "year": 2026,
        "label": "辽宁省2026年度考试录用公务员职位信息表",
        "publisher": "辽宁省公务员局（辽宁人事考试网）",
        "announcementPage": "https://www.lnrsks.com/html/gwy_zhaokaogonggao/6991.html",
        "sourcePage": "https://www.lnrsks.com/html/gwy_zhaokaogonggao/6991.html",
        "downloadUrl": "https://www.lnrsks.com/upfile/2026/20260127102632612.zip",
        "files": ["liaoning-2026.zip"],
        "synthCode": True,
    },
    {
        "id": "shengkao-jilin-2026",
        "region": "吉林",
        "year": 2026,
        "label": "吉林省2026年度各级机关考试录用公务员职位表",
        "publisher": "吉林省公务员局（集安市人民政府政务公开专栏原件）",
        "announcementPage": "https://www.jilinja.gov.cn/zwgk/gwykl/202604/t20260424_771723.html",
        "sourcePage": "https://www.jilinja.gov.cn/zwgk/gwykl/202604/t20260424_771723.html",
        "downloadUrl": "https://www.jilinja.gov.cn/zwgk/gwykl/202604/W020260424359700260324.xls",
        "files": ["jilin-2026.zip"],
    },
    {
        "id": "shengkao-heilongjiang-2026",
        "region": "黑龙江",
        "year": 2026,
        "label": "黑龙江省2026年度各级机关考试录用公务员招考计划",
        "publisher": "黑龙江省公务员局（黑龙江省公务员考试网）",
        "announcementPage": "https://www.hljsgwy.org.cn/tyzpwb/",
        "sourcePage": "https://www.hljsgwy.org.cn/tyzpwb/",
        "downloadUrl": "http://ouma-oss-sdgwy2019-qy.oss-cn-beijing.aliyuncs.com/hljgwy2026/b5a81762166baceba3faea6186e94923",
        "files": [
            "heilongjiang-2026-provcity.xls",
            "heilongjiang-2026-countytown.xls",
            "heilongjiang-2026-lawenf.xls",
            "heilongjiang-2026-village.xls",
        ],
    },
    {
        "id": "shengkao-anhui-2026",
        "region": "安徽",
        "year": 2026,
        "label": "安徽省2026年度考试录用公务员职位表",
        "publisher": "中共安徽省委组织部（安徽先锋网）",
        "announcementPage": "https://www.ahxf.gov.cn/Home/Content/1186069?ClassId=247",
        "sourcePage": "https://www.ahxf.gov.cn/Home/List/247",
        "downloadUrl": "https://file.ahxf.gov.cn/upload/file/20260115/6390406657052793418095909.xls",
        "files": ["anhui-2026-prov.xls", "anhui-2026-cities.zip"],
    },
    {
        "id": "shengkao-jiangxi-2026",
        "region": "江西",
        "year": 2026,
        "label": "江西省2026年度考试录用公务员职位表",
        "publisher": "中共江西省委组织部 / 江西省人事考试中心",
        "announcementPage": "http://www.jxpta.com/jxsrskszx/lpylks/pc/content/content_2013780769257484288.html",
        "sourcePage": "http://www.jxpta.com/jxsrskszx/lpylks/index.html",
        "downloadUrl": "http://www.jxpta.com/jxsrskszx/lpylks/2013780769257484288/bXTe8CXt.rar",
        "files": ["jiangxi-2026.xls"],
    },
    {
        "id": "shengkao-henan-2026",
        "region": "河南",
        "year": 2026,
        "label": "河南省2026年度统一考试录用公务员职位表",
        "publisher": "中共河南省委组织部 / 河南省人事考试中心",
        "announcementPage": "http://www.hnrsks.com/sitesources/hnsrskszx/page_pc/hnstykslygwyzl/dnzkgg/article197f077a15884b4dbfa18ee21e68319f.html",
        "sourcePage": "http://www.hnrsks.com/sitesources/hnsrskszx/page_pc/hnstykslygwyzl/dnzkgg/list1.html",
        "downloadUrl": "http://www.hnrsks.com/sitesources/hnsrskszx/upload/202601/20260104161140859.xlsx",
        "files": ["henan-2026.xlsx"],
    },
    {
        "id": "shengkao-hubei-2026",
        "region": "湖北",
        "year": 2026,
        "label": "湖北省2026年度省市县乡考试录用公务员招考职位表",
        "publisher": "湖北省公务员局（政府政务公开原件）",
        "announcementPage": "https://fgw.ezhou.gov.cn/lzhxxgk_4613/xxgkml/zkly/202601/t20260113_745910.html",
        "sourcePage": "https://fgw.ezhou.gov.cn/lzhxxgk_4613/xxgkml/zkly/202601/t20260113_745910.html",
        "downloadUrl": "https://fgw.ezhou.gov.cn/lzhxxgk_4613/xxgkml/zkly/202601/P020260113332818948138.xlsx",
        "files": ["hubei-2026.xlsx"],
    },
    {
        "id": "shengkao-hunan-2026",
        "region": "湖南",
        "year": 2026,
        "label": "湖南省2026年考试录用公务员职位表",
        "publisher": "湖南省公务员局（红星网）",
        "announcementPage": "https://www.hxw.gov.cn/content/2026/01/13/14851200.html",
        "sourcePage": "https://www.hxw.gov.cn/channel/20650_2.html",
        "downloadUrl": "https://img.hxw.gov.cn/2026/01-13/c8bf0670-4ac0-4d1b-acc8-5c2c06849917.xlsx",
        "files": ["hunan-2026.xlsx"],
        "synthCode": True,
    },
    {
        "id": "shengkao-guangxi-2026",
        "region": "广西",
        "year": 2026,
        "label": "广西壮族自治区2026年度考试录用公务员职位计划表",
        "publisher": "广西壮族自治区公务员局 / 广西人事考试院",
        "announcementPage": "https://www.gxpta.com.cn/ksxm/gwyzlks/gx2026ndkslygwyxdszt/2026ngwygg/t13229.html",
        "sourcePage": "https://www.gxpta.com.cn/ksxm/gwyzlks/gx2026ndkslygwyxdszt/2026ngwygg/",
        "downloadUrl": "https://www.gxpta.com.cn/ksxm/gwyzlks/gx2026ndkslygwyxdszt/2026ngwygg/P020260118397898449695.xlsx",
        "files": ["guangxi-2026.xlsx"],
    },
    {
        "id": "shengkao-hainan-2026",
        "region": "海南",
        "year": 2026,
        "label": "海南省2026年度考试录用公务员职位表",
        "publisher": "中共海南省委组织部（南海先锋网）",
        "announcementPage": "https://www.nanhaixf.gov.cn/",
        "sourcePage": "https://www.nanhaixf.gov.cn/",
        "downloadUrl": "https://www.nanhaixf.gov.cn/uploads/1/file/2026/01/20260115103924732_i2oefyac89ua.xls",
        "files": ["hainan-2026.xls"],
    },
    {
        "id": "shengkao-chongqing-2026",
        "region": "重庆",
        "year": 2026,
        "label": "重庆市2026年度考试录用公务员职位计划表",
        "publisher": "中共重庆市委组织部 / 重庆市人力资源和社会保障局",
        "announcementPage": "https://rlsbj.cq.gov.cn/ztzl/zqs2020ndkslygwyzl/gwyks2026/202601/t20260115_15323576.html",
        "sourcePage": "https://rlsbj.cq.gov.cn/ywzl/rsks/",
        "downloadUrl": "https://rlsbj.cq.gov.cn/ztzl/zqs2020ndkslygwyzl/gwyks2026/202601/P020260115741647496249.xlsx",
        "files": ["chongqing-2026.xlsx"],
        "synthCode": True,
        "preferDeptAliases": ["地区部门", "地区、部门"],
    },
    {
        "id": "shengkao-guizhou-2026",
        "region": "贵州",
        "year": 2026,
        "label": "贵州省2026年度省、市、县、乡四级机关考试录用公务员职位表",
        "publisher": "贵州省公务员局（贵州党建云 / 贵州人事考试信息网）",
        "announcementPage": "https://www.gzzzb.gov.cn/tzgg/20260116/20260116_860640.shtml",
        "sourcePage": "https://www.gzzzb.gov.cn/tzgg/20260116/20260116_860640.shtml",
        "downloadUrl": "https://www.gzzzb.gov.cn/visit/035b9b7f558e4714192516c70b46e663236c6a8e1a8ded59b4c976a165c0bb8c.xls",
        "files": ["guizhou-2026.zip"],
    },
    {
        "id": "shengkao-yunnan-2026",
        "region": "云南",
        "year": 2026,
        "label": "云南省2026年度考试录用公务员招考简章",
        "publisher": "云南省公务员局（云岭先锋网）",
        "announcementPage": "https://ylxf.1237125.cn/Html/News/2026/1/30/501739.html",
        "sourcePage": "https://ylxf.1237125.cn/Html/News/2026/1/30/501741.html",
        "downloadUrl": "https://ylxf.1237125.cn/Uploads/files/2026-02-04/f775689fb28e40069b78b3a4fec13f4e.xlsx",
        "files": ["yunnan-2026.xlsx"],
    },
    {
        "id": "shengkao-xizang-2026",
        "region": "西藏",
        "year": 2026,
        "label": "西藏自治区2026年高校毕业生公开考录公务员职位信息表",
        "publisher": "西藏自治区人力资源和社会保障厅",
        "announcementPage": "https://hrss.xizang.gov.cn/xwzx/tzgg/202512/t20251202_512168.html",
        "sourcePage": "https://hrss.xizang.gov.cn/xwzx/tzgg/202512/t20251202_512168.html",
        "downloadUrl": "https://ncstatic.clewm.net/rsrc/2025/1202/12/19cbfff4a1cdf2fd3d40b738d823ec5c.et",
        "files": ["xizang-2026.xls"],
    },
    {
        "id": "shengkao-shaanxi-2026",
        "region": "陕西",
        "year": 2026,
        "label": "陕西省2026年统一考试录用公务员职位表",
        "publisher": "陕西省公务员局（陕西省人民政府门户网站）",
        "announcementPage": "https://www.shaanxi.gov.cn/xw/ztzl/zxzt/zkzl/2026/2026/202601/t20260126_3607914.html",
        "sourcePage": "https://www.shaanxi.gov.cn/xw/ztzl/zxzt/zkzl/2026/2026/202601/t20260126_3607914.html",
        "downloadUrl": "https://www.shaanxi.gov.cn/xw/ztzl/zxzt/zkzl/2026/2026/202601/t20260126_3607914.html",
        "files": ["shaanxi-2026.xlsx"],
    },
    {
        "id": "shengkao-gansu-2026",
        "region": "甘肃",
        "year": 2026,
        "label": "甘肃省2026年度考试录用机关公务员和参公人员职位简表",
        "publisher": "中共甘肃省委组织部（甘肃组工网）",
        "announcementPage": "http://www.gszg.gov.cn/20260130/63be26d75f2f4f85afc576e8b887df9a/c.html",
        "sourcePage": "http://www.gszg.gov.cn/20260130/63be26d75f2f4f85afc576e8b887df9a/c.html",
        "downloadUrl": "http://www.gszg.gov.cn/20260130/63be26d75f2f4f85afc576e8b887df9a/2026013063be26d75f2f4f85afc576e8b887df9a_497e5ddc0d360048d3b033056f33d74b71.xls",
        "files": ["gansu-2026.xls"],
    },
    {
        "id": "shengkao-qinghai-2026",
        "region": "青海",
        "year": 2026,
        "label": "青海省2026年度考试录用公务员职位计划表",
        "publisher": "青海省公务员局（青海省人事考试信息网）",
        "announcementPage": "http://www.qhpta.com/ncms/article_86763f6eab886098d81ac276fa2a417f.shtml",
        "sourcePage": "http://www.qhpta.com/ncms/gwyks.shtml",
        "downloadUrl": "http://www.qhpta.com/ncms/gwyks.shtml",
        "files": ["qinghai-2026.xlsx"],
        "forwardFillDept": True,
    },
    {
        "id": "shengkao-ningxia-2026",
        "region": "宁夏",
        "year": 2026,
        "label": "宁夏回族自治区2026年考试录用公务员职位一览表",
        "publisher": "宁夏回族自治区公务员局（宁夏人事考试中心）",
        "announcementPage": "https://www.nxpta.com/gwyks/202601/t20260129_5081500.html",
        "sourcePage": "https://www.nxpta.com/gwyks/202601/t20260129_5081500.html",
        "downloadUrl": "https://www.nxpta.com/gwyks/202601/W020260129531475554020.xls",
        "files": ["ningxia-2026.xls"],
    },
    {
        "id": "shengkao-xinjiang-2026",
        "region": "新疆",
        "year": 2026,
        "label": "新疆维吾尔自治区2026年度面向社会公开考试录用公务员职位表",
        "publisher": "新疆维吾尔自治区公务员局（新疆人社厅官网）",
        "announcementPage": "https://rst.xinjiang.gov.cn/xjrst/c112487/202602/4e88e7fdf39f4faca7451ca207215388.shtml",
        "sourcePage": "https://rst.xinjiang.gov.cn/xjrst/c112487/202602/4e88e7fdf39f4faca7451ca207215388.shtml",
        "downloadUrl": "https://rst.xinjiang.gov.cn/xjrst/c112487/202602/4e88e7fdf39f4faca7451ca207215388/files/%E9%99%84%E4%BB%B61%EF%BC%9A%E6%96%B0%E7%96%86%E7%BB%B4%E5%90%BE%E5%B0%94%E8%87%AA%E6%B2%BB%E5%8C%BA2026%E5%B9%B4%E5%BA%A6%E9%9D%A2%E5%90%91%E7%A4%BE%E4%BC%9A%E5%85%AC%E5%BC%80%E8%80%83%E8%AF%95%E5%BD%95%E7%94%A8%E5%85%AC%E5%8A%A1%E5%91%98%E8%81%8C%E4%BD%8D%E8%A1%A8.xls",
        "files": ["xinjiang-2026.xls"],
        "xinjiangTitleCol": True,
    },
]

ALIASES = {
    "code": ["职位代码", "职位编码", "岗位代码", "岗位编码", "招录职位代码", "招考职位代码", "代码"],
    "seq": ["序号", "职位序号"],
    "areaCode": ["地区代码"],
    "departmentCode": ["部门代码", "部门编码", "单位代码", "单位编码", "招录机关代码"],
    "department": [
        "部门名称", "省直部门名称", "招录机关", "招录机关名称", "招录机关（单位）", "招录机关(单位)",
        "招录单位", "招录单位全称", "招考单位", "招考部门", "招考部门名称", "招录部门",
        "单位名称", "机关名称", "招聘单位", "用人单位", "县市区单位科室名称", "部门",
    ],
    "unit": [
        "用人司局", "单位或处室名称", "用人单位", "用人部门", "招录机关内设机构", "内设机构",
        "用人处（科）室", "用人处(科)室", "招录处室（科室）", "招录处室(科室)",
        "招考部门", "招考单位名称", "单位", "市州名称", "地区、部门", "地区部门", "机构名称", "招录单位",
    ],
    "title": [
        "招考职位", "职位名称", "招录职位", "考录职位", "岗位名称",
        "用人处（科）室及职位名称", "部门及职位", "职位", "岗位",
    ],
    "location": ["工作地点", "工作地区", "工作所在地", "工作单位所在地", "招考地区", "地区名称", "所属地区", "市（州）", "市(州)", "考区", "笔试考区", "地区", "单位地址"],
    "education": ["学历", "学历要求", "最低学历要求", "学历低限", "学历学位", "学历学位要求"],
    "qualifications": ["资格条件"],
    "major": ["专业", "专业要求", "专业类别", "招考专业", "专业（学科）类别", "专业(学科)类别"],
    "majorGrad": ["研究生专业", "研究生专业要求", "研究生专业名称及代码", "硕士研究生专业要求", "研究生"],
    "majorUnder": ["本科专业", "本科专业要求", "本科专业名称及代码", "大学本科专业要求", "本科"],
    "majorJunior": ["大专专业", "专科专业", "大专专业名称及代码", "专科专业名称及代码", "大学专科专业要求", "专科"],
    "recruits": ["招考人数", "招录人数", "考录人数", "录用人数", "招录数量", "招录计划", "招考计划", "计划人数", "招录名额", "招考名额", "录用名额", "录用计划（人）", "录用计划(人)", "招录指标", "招聘人数", "人数"],
    "institutionCategory": ["机构性质", "机构类别", "机关类别", "单位类别", "单位性质", "招录职位性质", "系统类别", "职位属性（行政或参公）"],
    "examCategory": ["考试类别", "考试类型", "笔试类别", "公共科目笔试类别", "笔试考试科目", "试卷类别", "试卷类型", "科目类别", "申论试卷类型", "申论类别", "申论考试类型", "使用试题", "职位类型", "职位类别", "职位属性"],
}

CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
SCI_RE = re.compile(r"^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$")
CJK_WRAP_RE = re.compile(r"([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])[ \t]*\n+[ \t]*([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])")


def clean_str(val) -> str:
    if val is None:
        return ""
    if isinstance(val, float) and math.isfinite(val) and val.is_integer():
        return str(int(val))
    s = str(val).replace("\r\n", "\n").replace("\r", "\n")
    s = CJK_WRAP_RE.sub(r"\1\2", s)
    s = s.replace("\n", " ").replace("\t", " ")
    s = CTRL_RE.sub("", s)
    return re.sub(r"\s+", " ", s).strip()


def norm_header(val) -> str:
    return re.sub(r"[\s\u3000]+", "", clean_str(val))


def clean_code(val, number_format="General") -> str:
    if val is None or isinstance(val, bool):
        return ""
    if isinstance(val, (int, float)):
        if not math.isfinite(val) or val != int(val) or val < 0 or val >= 10**18:
            return ""
        s = str(int(val))
        fmt = str(number_format or "General").split(";")[0]
        if re.fullmatch(r"0+", fmt):
            s = s.zfill(len(fmt))
        return s
    s = clean_str(val).replace(" ", "")
    if SCI_RE.match(s):
        return ""
    return s[:120]


def exam_category_label(value: str) -> str:
    compact = re.sub(r"\s+", "", value).replace("（", "(").replace("）", ")")
    return {
        "中央机关及其省级直属机构综合管理类": "副省级",
        "市(地)级及以下直属机构综合管理类": "地市级",
        "副省级": "副省级",
        "地市级": "地市级",
        "行政执法类": "行政执法类",
    }.get(compact, value)


def position_id(exam: str, year: int, region: str, dept_key: str, code: str) -> str:
    enc = lambda v: quote(str(v), safe="-_.!~*'()")
    return "pos:" + ":".join(map(enc, [exam, year, region, dept_key, code]))


def merged_lookup(ranges):
    columns = {}
    for r0, r1, c0, c1 in ranges:
        for col in range(c0, c1):
            columns.setdefault(col, []).append((r0, r1, c0))
    for col, intervals in columns.items():
        intervals.sort()
        columns[col] = ([r[0] for r in intervals], intervals)

    def origin(row, col):
        if col in columns:
            starts, intervals = columns[col]
            idx = bisect_right(starts, row) - 1
            if idx >= 0 and row < intervals[idx][1]:
                return intervals[idx][0], intervals[idx][2]
        return row, col

    return origin


def iter_workbooks(raw_dir: Path, spec: dict):
    zip_filter = spec.get("zipFilter", "")
    for fname in spec["files"]:
        path = raw_dir / fname
        if path.suffix.lower() in (".xls", ".xlsx"):
            yield fname, path
        elif path.suffix.lower() == ".zip":
            with zipfile.ZipFile(path) as zf:
                infos = sorted(
                    [i for i in zf.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX")],
                    key=lambda x: x.filename,
                )
                for info in infos:
                    try:
                        decoded = info.filename.encode("cp437").decode("gb18030")
                    except Exception:
                        decoded = info.filename
                    if not decoded.lower().endswith((".xls", ".xlsx")):
                        continue
                    if zip_filter and zip_filter not in decoded:
                        continue
                    with tempfile.NamedTemporaryFile(suffix=Path(decoded).suffix.lower(), delete=False) as tf:
                        tf.write(zf.read(info))
                        tmp = Path(tf.name)
                    try:
                        yield Path(decoded).name, tmp
                    finally:
                        tmp.unlink(missing_ok=True)


def iter_sheets(path: Path):
    if path.suffix.lower() == ".xls":
        book = xlrd.open_workbook(path, formatting_info=True, on_demand=True)
        try:
            for sheet in book.sheets():
                origin = merged_lookup(sheet.merged_cells)

                def get(row, col, _s=sheet, _o=origin, _b=book):
                    if row >= _s.nrows or col >= _s.ncols:
                        return None, "General"
                    r0, c0 = _o(row, col)
                    cell = _s.cell(r0, c0)
                    xf = _b.xf_list[cell.xf_index]
                    fmt = _b.format_map[xf.format_key].format_str
                    return cell.value, fmt

                yield sheet.name, sheet.nrows, sheet.ncols, get
        finally:
            book.release_resources()
    else:
        book = openpyxl.load_workbook(path, data_only=True, keep_links=False)
        try:
            for sheet in book.worksheets:
                origin = merged_lookup(
                    [(r.min_row - 1, r.max_row, r.min_col - 1, r.max_col) for r in sheet.merged_cells.ranges]
                )
                # Cache rows in memory per sheet for fast random access
                grid = list(sheet.iter_rows(values_only=False))
                nrows = len(grid)
                ncols = max((len(r) for r in grid), default=0)

                def get(row, col, _g=grid, _o=origin):
                    if row >= len(_g):
                        return None, "General"
                    r0, c0 = _o(row, col)
                    if r0 >= len(_g) or c0 >= len(_g[r0]):
                        return None, "General"
                    cell = _g[r0][c0]
                    return cell.value, cell.number_format

                yield sheet.title, nrows, ncols, get
        finally:
            book.close()


def detect_headers(nrows: int, ncols: int, get, spec: dict):
    """Detect 1-row, 2-row, or 3-row (blank-spacer) merged header block."""
    sub_header_tokens = {
        "专业", "学历", "学位", "专业要求", "学历要求", "申论类别",
        "专业科目", "是否设置", "公安类专业科目", "专科", "本科", "研究生",
    }
    for row in range(min(nrows, 12)):
        row_vals = [norm_header(get(row, c)[0]) for c in range(ncols)]
        if sum(1 for v in row_vals if v) < 4:
            continue
        # Check if row+1 (or row+2 when row+1 is blank or a vertically-merged repeat of row) is a sub-header
        sub_offset = 0
        sub_vals = []
        if row + 1 < nrows:
            cand_vals = [norm_header(get(row + 1, c)[0]) for c in range(ncols)]
            if sum(1 for v in cand_vals if v in sub_header_tokens) >= 2:
                sub_offset = 1
                sub_vals = cand_vals
            else:
                is_spacer = sum(1 for v in cand_vals if v) <= 1 or all(
                    (not cand_vals[c] or cand_vals[c] == row_vals[c]) for c in range(ncols)
                )
                if is_spacer and row + 2 < nrows:
                    cand_vals2 = [norm_header(get(row + 2, c)[0]) for c in range(ncols)]
                    if sum(1 for v in cand_vals2 if v in sub_header_tokens) >= 2:
                        sub_offset = 2
                        sub_vals = cand_vals2

        effective = []
        for c in range(ncols):
            v1 = row_vals[c]
            v2 = sub_vals[c] if sub_offset and c < len(sub_vals) else ""
            effective.append(v2 if (v2 and v2 != v1) else v1)

        cand = {}
        # Priority order matching: assign department before unit so primary department column wins
        used_cols = set()
        for field in (
            "code", "areaCode", "departmentCode", "department", "title", "unit",
            "location", "education", "qualifications", "major", "majorGrad", "majorUnder", "majorJunior",
            "recruits", "institutionCategory", "examCategory", "seq",
        ):
            aliases = list(ALIASES[field])
            if field == "department" and spec.get("preferDeptAliases"):
                aliases = list(spec["preferDeptAliases"]) + [a for a in aliases if a not in spec["preferDeptAliases"]]
            if field == "title" and spec.get("xinjiangTitleCol"):
                aliases = ["职位类别"] + aliases
            if field == "examCategory" and spec.get("xinjiangTitleCol"):
                aliases = [a for a in aliases if a != "职位类别"]
            for alias in aliases:
                hit = next((c for c, v in enumerate(effective) if v == alias and c not in used_cols), None)
                if hit is not None:
                    cand[field] = hit
                    used_cols.add(hit)
                    break

        has_dept = "department" in cand
        has_title = "title" in cand
        has_code = "code" in cand or spec.get("synthCode")
        if has_dept and has_title and has_code:
            data_start = row + sub_offset + 1
            return cand, data_start
    return None, None


def convert_province(raw_dir: Path, spec: dict) -> dict:
    positions = []
    seen = {}
    sheets_meta = []
    file_hashes = hashlib.sha256()
    for fname in spec["files"]:
        file_hashes.update((raw_dir / fname).read_bytes())
    sha256 = file_hashes.hexdigest()

    sheet_seq = 0
    for wb_name, wb_path in iter_workbooks(raw_dir, spec):
        wb_stem = Path(wb_name).stem
        for sheet_name, nrows, ncols, get in iter_sheets(wb_path):
            if nrows < 2 or ncols < 4:
                continue
            cand, first_row = detect_headers(nrows, ncols, get, spec)
            if cand is None:
                continue
            sheet_seq += 1
            # Make sheet label readable & bounded (<=120 chars)
            if len(spec["files"]) > 1 or any(f.endswith(".zip") for f in spec["files"]):
                source_sheet = f"{wb_stem}·{sheet_name}" if sheet_name not in ("Sheet1", "职位表", wb_stem) else wb_stem
            else:
                source_sheet = sheet_name
            source_sheet = clean_str(source_sheet)[:120] or f"表{sheet_seq}"

            sheet_count = 0
            forward_fill = bool(spec.get("forwardFillDept"))
            dept_sub_col = (
                cand["department"] + 1
                if forward_fill and cand["department"] + 1 < cand["title"] and (cand["department"] + 1) not in cand.values()
                else None
            )
            last_dept = ""
            last_dept_sub = ""
            code_headers = set(ALIASES["code"])
            dept_headers = set(ALIASES["department"])
            title_headers = set(ALIASES["title"]) | {"职位类别"}
            note_re = re.compile(r"^(备注|注\s*[：:]|说明\s*[：:]|填表说明|温馨提示|合计|总计|小计)")
            target_group_re = re.compile(r"^(面向|定向)")
            qinghai_agency_re = re.compile(
                r"^(.+?)(?=(?:[一二三四]级(?:主任科员|主办|警长|法官助理|检察官助理|行政执法员)|主任科员|主办|科员|警员|法官助理|检察官助理|行政执法员|书记员))"
            )
            qual_edu_re = re.compile(
                r"((?:国民教育|全日制)?[^，。,；;]*?(?:研究生|本科|大专|专科|中专|高中)[^，。,；;]*?学历(?:及以上)?)"
            )
            for r in range(first_row, nrows):
                raw_dept = clean_str(get(r, cand["department"])[0])[:300]
                title = clean_str(get(r, cand["title"])[0])[:300]
                extra_unit = ""
                if forward_fill:
                    raw_dept = re.sub(r"\s*[（(]\s*\d+\s*人\s*[）)]\s*$", "", raw_dept).strip()
                    if raw_dept and not note_re.match(raw_dept):
                        last_dept = raw_dept
                        last_dept_sub = ""
                    dept = raw_dept or last_dept
                    if dept_sub_col is not None:
                        raw_sub = clean_str(get(r, dept_sub_col)[0])[:300]
                        raw_sub = re.sub(r"\s*[（(]\s*\d+\s*人\s*[）)]\s*$", "", raw_sub).strip()
                        if raw_sub:
                            last_dept_sub = raw_sub
                        dept_sub = raw_sub or last_dept_sub
                        if dept_sub:
                            if target_group_re.match(dept):
                                extra_unit = dept
                                dept = f"{dept_sub}公安机关" if not dept_sub.endswith(("局", "机关", "厅", "院")) else dept_sub
                            elif dept and dept_sub != dept:
                                dept = f"{dept}·{dept_sub}"[:300]
                    elif dept and target_group_re.match(dept) and title:
                        m_agency = qinghai_agency_re.match(title)
                        if m_agency and len(m_agency.group(1).strip()) >= 2:
                            extra_unit = dept
                            dept = m_agency.group(1).strip()[:300]
                else:
                    dept = raw_dept
                if not dept or not title:
                    continue
                # Skip merged full-width banners/footnotes, summary rows, and repeated headers
                if dept == title:
                    continue
                if note_re.match(dept) or note_re.match(title):
                    continue
                if norm_header(dept) in dept_headers and norm_header(title) in title_headers:
                    continue

                raw_code = ""
                if "code" in cand:
                    raw_code = clean_code(*get(r, cand["code"]))
                    if norm_header(raw_code) in code_headers:
                        continue
                if not raw_code:
                    if spec.get("synthCode"):
                        seq_val = clean_code(*get(r, cand["seq"])) if "seq" in cand else ""
                        if norm_header(seq_val) in ("序号", "职位序号"):
                            continue
                        raw_code = f"S{sheet_seq:02d}-{seq_val or (r + 1)}"
                    else:
                        continue

                dept_code = clean_code(*get(r, cand["departmentCode"])) if "departmentCode" in cand else ""
                if spec.get("combineAreaDeptCode") and "areaCode" in cand:
                    area_code = clean_code(*get(r, cand["areaCode"]))
                    if area_code and dept_code:
                        dept_code = f"{area_code}-{dept_code}"
                    elif area_code:
                        dept_code = area_code

                unit = clean_str(get(r, cand["unit"])[0])[:4000] if "unit" in cand else ""
                if not unit and extra_unit:
                    unit = extra_unit[:4000]
                if unit == dept:
                    unit = ""
                location = clean_str(get(r, cand["location"])[0])[:4000] if "location" in cand else ""
                education = clean_str(get(r, cand["education"])[0])[:4000] if "education" in cand else ""
                if not education and "qualifications" in cand:
                    qual_text = clean_str(get(r, cand["qualifications"])[0])
                    m_edu = qual_edu_re.search(qual_text)
                    if m_edu:
                        education = m_edu.group(1).strip()[:4000]

                major_parts = []
                if "major" in cand:
                    m = clean_str(get(r, cand["major"])[0])
                    if m:
                        major_parts.append(m)
                for lbl, key in (("研究生", "majorGrad"), ("本科", "majorUnder"), ("专科", "majorJunior")):
                    if key in cand:
                        mv = clean_str(get(r, cand[key])[0])
                        if mv:
                            major_parts.append(f"{lbl}：{mv}")
                major = "；".join(major_parts)[:4000]

                recruits = None
                if "recruits" in cand:
                    rv = clean_str(get(r, cand["recruits"])[0])
                    m_num = re.match(r"^(\d+)", rv)
                    if m_num:
                        num = int(m_num.group(1))
                        if 0 <= num <= 100000:
                            recruits = num

                inst_cat = clean_str(get(r, cand["institutionCategory"])[0])[:4000] if "institutionCategory" in cand else None
                exam_cat = clean_str(get(r, cand["examCategory"])[0])[:4000] if "examCategory" in cand else None

                code = raw_code
                pid = position_id("shengkao", spec["year"], spec["region"], dept_code or dept, code)
                if pid in seen:
                    if spec.get("dedupe"):
                        continue
                    # Disambiguate rare same-dept same-code rows across sheets cleanly
                    suffix = 2
                    while True:
                        alt_code = f"{raw_code}-{suffix}"
                        alt_pid = position_id("shengkao", spec["year"], spec["region"], dept_code or dept, alt_code)
                        if alt_pid not in seen:
                            code = alt_code
                            pid = alt_pid
                            break
                        suffix += 1
                seen[pid] = f"{source_sheet}:{r + 1}"

                item = {
                    "id": pid,
                    "exam": "shengkao",
                    "year": spec["year"],
                    "region": spec["region"],
                    "code": code,
                    "departmentCode": dept_code,
                    "department": dept,
                    "title": title,
                    "unit": unit,
                    "location": location or spec["region"],
                    "education": education,
                    "major": major,
                    "recruits": recruits,
                    "sourceId": spec["id"],
                    "sourceSheet": source_sheet,
                    "sourceRow": min(r + 1, 100001),
                }
                if inst_cat:
                    item["institutionCategory"] = inst_cat
                if exam_cat:
                    item["examCategory"] = exam_cat
                    item["examCategoryLabel"] = exam_category_label(exam_cat)
                positions.append(item)
                sheet_count += 1
            if sheet_count:
                sheets_meta.append({"name": source_sheet, "count": sheet_count})

    if not positions or len(positions) > 50000:
        raise RuntimeError(f"{spec['id']}: invalid position count {len(positions)}")

    return {
        "schemaVersion": 1,
        "source": {
            "id": spec["id"],
            "label": spec["label"],
            "exam": "shengkao",
            "year": spec["year"],
            "region": spec["region"],
            "publisher": spec["publisher"],
            "sourceType": "published",
            "sourcePage": spec["sourcePage"],
            "announcementPage": spec["announcementPage"],
            "downloadUrl": spec["downloadUrl"],
            "retrievedAt": RETRIEVED_AT,
            "fileName": spec["files"][0],
            "sha256": sha256,
            "count": len(positions),
            "sheets": sheets_meta,
        },
        "positions": positions,
    }


def write_search_index(datasets_in_order: list[dict], out_path: Path) -> int:
    lines = []
    for cat_idx, ds in enumerate(datasets_in_order):
        for row_idx, p in enumerate(ds["positions"]):
            haystack = " ".join([
                str(p.get("code") or ""),
                str(p.get("departmentCode") or ""),
                str(p.get("department") or ""),
                str(p.get("unit") or ""),
                str(p.get("title") or ""),
                str(p.get("location") or ""),
            ]).replace("\t", " ").replace("\r", " ").replace("\n", " ").lower()
            lines.append(f"{cat_idx}\t{row_idx}\t{haystack}\n")
    payload = "".join(lines).encode("utf-8")
    with open(out_path, "wb") as raw_f, gzip.GzipFile(filename="", mode="wb", fileobj=raw_f, compresslevel=9, mtime=0) as gz:
        gz.write(payload)
    return out_path.stat().st_size


def main():
    raw_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(os.environ["PROVINCIAL_RAW_DIR"])
    guokao_path = OUT_DIR / "guokao-2027.json"
    guokao = json.loads(guokao_path.read_text(encoding="utf-8"))
    index_entries = [
        {
            "file": "guokao-2027.json",
            "source": guokao["source"],
        }
    ]
    all_datasets = [guokao]
    total_prov = 0
    total_gz_bytes = 0
    for spec in PROVINCIAL_SOURCES:
        dataset = convert_province(raw_dir, spec)
        out_name = f"{spec['id']}.json.gz"
        out_path = OUT_DIR / out_name
        payload = (json.dumps(dataset, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with open(out_path, "wb") as raw_f, gzip.GzipFile(filename="", mode="wb", fileobj=raw_f, compresslevel=9, mtime=0) as gz:
            gz.write(payload)
        gz_size = out_path.stat().st_size
        total_gz_bytes += gz_size
        total_prov += len(dataset["positions"])
        all_datasets.append(dataset)
        index_entries.append({
            "file": out_name,
            "source": dataset["source"],
        })
        print(f"OK {spec['id']:28s} {spec['region']:4s} {spec['year']} | {len(dataset['positions']):6d} positions | {gz_size / 1024:6.1f} KB gz")

    search_index_path = OUT_DIR / "search-index.tsv.gz"
    search_index_bytes = write_search_index(all_datasets, search_index_path)

    index_path = OUT_DIR / "bundled-index.json"
    index_path.write_text(
        json.dumps({
            "schemaVersion": 1,
            "generatedAt": RETRIEVED_AT,
            "searchIndexFile": "search-index.tsv.gz",
            "catalogs": index_entries,
        }, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"\nDONE: 30 provinces, {total_prov} provincial positions (+ {len(guokao['positions'])} guokao = {total_prov + len(guokao['positions'])} total), {total_gz_bytes / (1024 * 1024):.2f} MB catalogs gz + {search_index_bytes / 1024:.1f} KB search-index gz.")


if __name__ == "__main__":
    main()
